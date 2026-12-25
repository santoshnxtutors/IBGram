import "server-only";

import type { Prisma } from "@prisma/client";

import { isViewingAs } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { sharedLimit } from "@/lib/rate-limit-shared";

import { grantsOpening } from "./access";
import { effectivePrice } from "./offer";
import type { ViewResult } from "./questions";
import type { OpenSuite } from "./suite";
import {
  admitMock,
  admitQuestions,
  admitSolutions,
  coveredByPaid,
  decideTrial,
  emptyUsage,
  limitedAccount,
  readUsage,
  spreadByDifficulty,
  summariseUsage,
  trialChoicesHref,
  trialFullMessage,
  trialLimitsOf,
  type PaidCover,
  type TrialLimits,
  type TrialSummary,
  type TrialUsage,
} from "./trial";
import type { ProductDetails, Question } from "./types";

/**
 * The trial's limits, on the server. Every suite action that serves questions,
 * marks them or opens a mock asks `trialOf` and, for a learner whose only
 * access is a trial, lets through only the trial's share (trial.ts). What a
 * trial opened is kept as JSON on the learner's ResProgress row for the trial
 * product: no new table, and one row lock per learner keeps two tabs from
 * racing past a limit.
 */

export type TrialScope = {
  /** The trial product (a bundle with details.trial). */
  productId: string;
  slug: string;
  priceUsd: number;
  limits: TrialLimits;
  /** What the learner holds besides the trial: never limited. */
  paid: PaidCover;
  /** The page listing the course's choices, for the "unlock" link. */
  href: string;
  message: string;
};

/** The trial's limit on calls that send sets, per hour (everyone else keeps the 120 in abuse.ts). One bucket; each trial's own number. */
const limiters = new Map<number, (key: string) => Promise<boolean>>();
export function trialSetLimit(perHour: number) {
  let limiter = limiters.get(perHour);
  if (!limiter) {
    limiter = sharedLimit("res-questions-trial", perHour, 60 * 60_000);
    limiters.set(perHour, limiter);
  }
  return limiter;
}

type TrialProduct = { id: string; slug: string; details: ProductDetails; priceUsd: number };

/** The trial products, read at most once a minute: most learners never had a trial, and they pay one cheap query for it. */
let trialCache: { at: number; map: Map<string, TrialProduct> } | null = null;
async function trialProducts(): Promise<Map<string, TrialProduct>> {
  if (trialCache && Date.now() - trialCache.at < 60_000) return trialCache.map;
  const rows = await prisma.resProduct.findMany({ select: { id: true, slug: true, details: true, priceUsd: true } });
  const map = new Map<string, TrialProduct>();
  for (const row of rows) {
    const details = (row.details ?? {}) as ProductDetails;
    if (details.trial) map.set(row.slug, { id: row.id, slug: row.slug, details, priceUsd: Number(row.priceUsd) });
  }
  trialCache = { at: Date.now(), map };
  return map;
}

const liveGrant = () => ({ revokedAt: null, OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }] });

/** What the learner paid for the trial: the order's dollars when it was paid in dollars, else today's price (a launch price honoured). */
async function paidFor(product: TrialProduct, orderId: string | null): Promise<number> {
  const order = orderId ? await prisma.resOrder.findUnique({ where: { id: orderId }, select: { currency: true, amount: true, status: true } }).catch(() => null) : null;
  const amount = Number(order?.amount);
  if (order?.status === "paid" && order.currency === "USD" && Number.isFinite(amount) && amount > 0) return amount;
  return effectivePrice(product).priceUsd;
}

/** null: no trial limits for this learner on this suite (a full holder, a tutor, staff, or staff viewing as the learner). */
export async function trialOf(user: { id: string; accountType: string | null }, open: OpenSuite): Promise<TrialScope | null> {
  if (!limitedAccount(user)) return null;
  const held = open.family.filter((f) => f.held);
  if (held.length === 0) return null;
  // The cheap path: no live trial grant at all, no limits. One count, on the cached trial slugs.
  const trials = await trialProducts();
  if (trials.size === 0) return null;
  const onTrial = await prisma.resAccess.count({ where: { userId: user.id, scope: { in: [...trials.keys()].map((slug) => `product:${slug}`) }, ...liveGrant() } });
  if (onTrial === 0) return null;

  const siblings = await Promise.all(held.map(async (s) => ({ years: s.years, tier: s.tier, grants: await grantsOpening(user.id, { slug: s.slug, kind: "suite" }) })));
  const decision = decideTrial(
    siblings.map((s) => ({ years: s.years, tier: s.tier, scopes: s.grants.map((g) => g.scope) })),
    new Set(trials.keys()),
    { years: open.years, extended: open.extended },
  );
  if (!decision) return null;
  // Staff looking through a learner's eyes see what the learner sees, and write nothing.
  if (await isViewingAs()) return null;
  const product = trials.get(decision.trialSlug);
  if (!product) return null;
  const grant = siblings.flatMap((s) => s.grants).find((g) => g.scope === `product:${product.slug}` && g.orderId);
  const priceUsd = await paidFor(product, grant?.orderId ?? null);
  return {
    productId: product.id,
    slug: product.slug,
    priceUsd,
    limits: trialLimitsOf(product.details.trial),
    paid: decision.paid,
    href: trialChoicesHref(open.product.slug),
    message: trialFullMessage(priceUsd),
  };
}

const key = (userId: string, productId: string) => ({ userId_productId: { userId, productId } });

/** Read, decide and write one learner's usage under a row lock, so parallel requests cannot both take the last place. */
async function withUsage<T>(userId: string, productId: string, decide: (usage: TrialUsage) => { next: TrialUsage | null; result: T }): Promise<T> {
  // Two first-ever calls at once can both try to create the row; the loser finds it made and goes on.
  await prisma.resProgress
    .upsert({ where: key(userId, productId), create: { userId, productId, state: emptyUsage() as unknown as Prisma.InputJsonValue }, update: {} })
    .catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code !== "P2002") throw error;
    });
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ state: unknown }[]>`SELECT "state" FROM "ResProgress" WHERE "userId" = ${userId} AND "productId" = ${productId} FOR UPDATE`;
    const { next, result } = decide(readUsage(rows[0]?.state));
    if (next) await tx.resProgress.update({ where: key(userId, productId), data: { state: next as unknown as Prisma.InputJsonValue } });
    return result;
  });
}

export async function usageOf(userId: string, productId: string): Promise<TrialUsage> {
  const row = await prisma.resProgress.findUnique({ where: key(userId, productId), select: { state: true } });
  return readUsage(row?.state);
}

/** For the counter on the course page. */
export async function trialSummary(userId: string, trial: TrialScope): Promise<TrialSummary> {
  return summariseUsage(await usageOf(userId, trial.productId), trial.limits, new Date());
}

/** Extended-only flags, read only when part of the course is paid for (SL bought, HL on trial). */
async function paidCovered(questions: Question[], paid: PaidCover): Promise<Set<string>> {
  if (paid.standard.length === 0 || questions.length === 0) return new Set();
  const rows = await prisma.resQuestion.findMany({ where: { id: { in: questions.map((q) => q.id) } }, select: { id: true, extended: true, year: true } });
  return new Set(rows.filter((row) => coveredByPaid(row, paid)).map((row) => row.id));
}

/**
 * The questions of this set the trial may send: paid ones, ones opened before, then new ones while
 * the limits have room (`spread`: a mix of difficulties, for a topic's bank). `blocked`: some were
 * held back, so the screen says why.
 */
export async function serveQuestions(userId: string, trial: TrialScope, questions: Question[], opts: { spread?: boolean } = {}): Promise<{ questions: Question[]; blocked: boolean }> {
  const covered = await paidCovered(questions, trial.paid);
  const rest = questions.filter((q) => !covered.has(q.id));
  if (rest.length === 0) return { questions, blocked: false };
  const ordered = opts.spread ? spreadByDifficulty(rest) : rest;
  const candidates = ordered.map((q) => ({ id: q.id, topic: q.topic ?? null, p3: q.paper === "P3" }));
  const { allowed, blocked } = await withUsage(userId, trial.productId, (usage) => {
    const out = admitQuestions(usage, trial.limits, candidates, new Date());
    return { next: out.added.length ? out.next : null, result: out };
  });
  return { questions: questions.filter((q) => covered.has(q.id) || allowed.has(q.id)), blocked };
}

/** Only questions this learner has been sent (or holds outright) may be checked or handed in. */
export async function onlyOpened(userId: string, trial: TrialScope, questions: Question[]): Promise<Question[]> {
  const [covered, usage] = await Promise.all([paidCovered(questions, trial.paid), usageOf(userId, trial.productId)]);
  return questions.filter((q) => covered.has(q.id) || usage.q[q.id]);
}

/** Which of these questions' worked solutions and mark schemes may be shown; the rest are marked without them. */
export async function solutionsAllowed(userId: string, trial: TrialScope, questions: Question[]): Promise<Set<string>> {
  const covered = await paidCovered(questions, trial.paid);
  const ids = questions.filter((q) => !covered.has(q.id)).map((q) => q.id);
  if (ids.length === 0) return covered;
  const { allowed } = await withUsage(userId, trial.productId, (usage) => {
    const out = admitSolutions(usage, trial.limits, ids);
    return { next: out.added.length ? out.next : null, result: out };
  });
  return new Set([...covered, ...allowed]);
}

/** May the trial open this mock paper? Records it when it is new. */
export async function openMock(userId: string, trial: TrialScope, mock: { key: string; year: number | null; tier: "standard" | "extended" | null }): Promise<boolean> {
  if (coveredByPaid({ year: mock.year, extended: mock.tier === "extended" }, trial.paid)) return true;
  return withUsage(userId, trial.productId, (usage) => {
    const out = admitMock(usage, trial.limits, mock.key);
    return { next: out.added ? out.next : null, result: out.ok };
  });
}

/** A marked question with its answer, worked solution and mark scheme held back, and why. */
export function withheld(result: ViewResult, trial: Pick<TrialScope, "href" | "message">): ViewResult {
  const note = `<p><strong>${trial.message}</strong> <a href="${trial.href}">See your choices</a></p>`;
  return {
    ...result,
    parts: result.parts.map((part) => ({ ...part, solutionHtml: note, expectedHtml: null, scheme: [], claimable: [] })),
  };
}

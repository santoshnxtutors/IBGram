import "server-only";

import { randomUUID } from "node:crypto";

import { isViewingAs } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { sharedLimit } from "@/lib/rate-limit-shared";

import { markQuestion } from "./marking";
import { progressState, withProgressState } from "./progress-lock";
import { toViewResult, type ViewResult } from "./questions";
import {
  check,
  countedMarks,
  emptyRevealState,
  giveUp,
  noteServed,
  openFull,
  readRevealState,
  revealSettingsOf,
  revealView,
  sameEverywhere,
  stuck,
  tooFast,
  type MarkedPart,
  type MoveResult,
  type QuestionMemo,
  type Refusal,
  type RevealSettings,
  type RevealState,
} from "./reveal";
import type { OpenSuite } from "./suite";
import { solutionsAllowed, type TrialScope } from "./trial-gate";
import type { Question, QuestionResult, Ticks } from "./types";

/**
 * "Try first, then see" on the server (rules in reveal.ts). Every suite action
 * that marks practice asks `revealOf`: a student (not a tutor, a teacher's
 * approved school account, staff, or staff viewing as the student) on a course
 * whose `details.reveal.enabled` is not false gets a scope, and from then on
 * the action sends only what each part's stage shows. Anyone else gets null
 * and today's full results, unchanged.
 *
 * The learner's state is JSON on their ResProgress row for the course's pool
 * product, written under the same row lock the trial uses.
 */

export type RevealScope = { userId: string; productId: string; settings: RevealSettings };

/** Reveal actions per hour: far past any real student, and a ceiling on a script. */
export const revealLimit = sharedLimit("res-reveal", 300, 60 * 60_000);

export async function revealOf(user: { id: string; accountType: string | null }, open: OpenSuite): Promise<RevealScope | null> {
  const settings = revealSettingsOf(open.pool.details?.reveal, open.product.details?.reveal);
  if (!settings.enabled) return null;
  if (user.accountType !== "student") return null;
  // Staff looking through a learner's eyes write nothing, and see everything.
  if (await isViewingAs()) return null;
  // A school or institute approved to buy team licences is a teacher's account.
  const org = await prisma.resOrg.findUnique({ where: { userId: user.id }, select: { status: true } }).catch(() => null);
  if (org?.status === "approved") return null;
  return { userId: user.id, productId: open.pool.id, settings };
}

function withState<T>(scope: RevealScope, decide: (state: RevealState) => { next: RevealState | null; result: T }): Promise<T> {
  return withProgressState(scope.userId, scope.productId, readRevealState, emptyRevealState, decide);
}

export function revealStateOf(scope: RevealScope): Promise<RevealState> {
  return progressState(scope.userId, scope.productId, readRevealState);
}

/** Questions just sent to the browser: their served time, for the "too fast" check. */
export async function markServed(scope: RevealScope, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const now = Date.now();
  await withState(scope, (state) => ({ next: noteServed(state, ids, now), result: null }));
}

/** What `markPart` produced, as the reveal rules weigh it. `paper`: self-marked parts the student did on paper. */
export function markedParts(q: Question, result: QuestionResult, paper: ReadonlySet<string> = new Set()): MarkedPart[] {
  return result.parts.map((part) => ({
    label: part.label,
    kind: part.kind,
    marks: q.parts.find((p) => p.label === part.label)?.marks ?? part.max,
    got: part.got,
    given: part.given,
    paper: part.kind === "self" && paper.has(part.label),
  }));
}

/** Self-marked labels a student said they did on paper, kept to this question's self parts. */
export function cleanPaper(raw: unknown, q: Question): Set<string> {
  const labels = new Set(q.parts.filter((p) => p.kind === "self").map((p) => p.label));
  return new Set((Array.isArray(raw) ? raw : []).filter((x): x is string => typeof x === "string" && labels.has(x)));
}

/** Ticks only on parts already open before this request: a line nobody has seen cannot be claimed. */
export function openTicks(ticks: Record<string, number[]> | undefined, memo: QuestionMemo | undefined): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [label, list] of Object.entries(ticks ?? {})) if (memo?.p[label]?.r) out[label] = list;
  return out;
}

export function openTicksAll(ticks: Ticks, state: RevealState): Ticks {
  const out: Ticks = {};
  for (const [id, parts] of Object.entries(ticks ?? {})) out[id] = openTicks(parts, state.q[id]);
  return out;
}

export type RevealMove = { memo: QuestionMemo | undefined; refused: Refusal | null; counted: boolean; ok: boolean; result: QuestionResult };

/** A bank question: is a mark already stored for it? Asked before a move, so a mark stored before this rule is never touched. */
async function markStored(userId: string, q: Question): Promise<boolean> {
  if (q.mode !== "bank") return false;
  const row = await prisma.resMark.findUnique({ where: { userId_questionId: { userId, questionId: q.id } }, select: { id: true } });
  return !!row;
}

/**
 * Run one move under the lock, reading the state once: the answers are marked there, with ticks only
 * on parts already open, then the move decides. The state is written only when the move changed it.
 */
async function move(
  scope: RevealScope,
  q: Question,
  input: { answers: Record<string, string>; ticks: Record<string, number[]> },
  run: (state: RevealState, now: number, result: QuestionResult) => MoveResult & { ok?: boolean },
): Promise<RevealMove> {
  const now = Date.now();
  const stored = await markStored(scope.userId, q);
  return withState(scope, (state) => {
    const result = markQuestion(q, input.answers, openTicks(input.ticks, state.q[q.id]));
    const out = run(state, now, result);
    const changed = out.state !== state;
    const memo = out.state.q[q.id];
    // The first counted move on a bank question decides once whose stored mark it is.
    if (changed && out.counted && q.mode === "bank" && memo && memo.k === undefined) memo.k = stored ? 0 : 1;
    return { next: changed ? out.state : null, result: { memo, refused: out.refused, counted: out.counted, ok: out.ok ?? true, result } };
  });
}

export type RevealInput = { answers: Record<string, string>; ticks: Record<string, number[]> };

export function revealCheck(scope: RevealScope, q: Question, input: RevealInput, paper: ReadonlySet<string>): Promise<RevealMove> {
  return move(scope, q, input, (state, now, result) => check(state, scope.settings, { questionId: q.id, parts: markedParts(q, result, paper), now }));
}

export function revealStuck(scope: RevealScope, q: Question, input: RevealInput, label: string): Promise<RevealMove> {
  return move(scope, q, input, (state, now, result) => {
    const part = markedParts(q, result).find((p) => p.label === label);
    if (!part) return { state, events: [], refused: null, counted: false, ok: false };
    return stuck(state, scope.settings, { questionId: q.id, part, now, needsTry: q.mode === "mastery" });
  });
}

export function revealGiveUp(scope: RevealScope, q: Question, input: RevealInput): Promise<RevealMove> {
  return move(scope, q, input, (state, now, result) => giveUp(state, scope.settings, { questionId: q.id, parts: markedParts(q, result), now }));
}

export function revealFull(scope: RevealScope, q: Question, input: RevealInput, label: string): Promise<RevealMove> {
  return move(scope, q, input, (state, now) => openFull(state, scope.settings, { questionId: q.id, label, now }));
}

/**
 * A set handed in: each question's attempted parts take their first try. The time check weighs the
 * whole set (its earliest served time against every mark tried), and the same text typed in three
 * or more parts across the set is weak.
 */
export async function revealSet(
  scope: RevealScope,
  questions: Question[],
  results: QuestionResult[],
  paper: Record<string, ReadonlySet<string>>,
): Promise<{ memos: Record<string, QuestionMemo | undefined>; refused: Refusal | null }> {
  const now = Date.now();
  return withState(scope, (start) => {
    const marked = questions.map((q, i) => markedParts(q, results[i], paper[q.id]));
    const tried = marked.flatMap((parts, i) =>
      parts.filter((p) => !start.q[questions[i].id]?.p[p.label]?.r && (p.given.trim() || p.paper)).map((p) => ({ ...p, key: `${questions[i].id}:${p.label}` })),
    );
    const served = questions.map((q) => start.sv[q.id]).filter((at): at is number => typeof at === "number");
    const servedAt = served.length ? Math.min(...served) : undefined;
    const budget = tried.reduce((sum, p) => sum + p.marks, 0);
    const across = sameEverywhere(tried, 3);
    const fast = tooFast(servedAt, now, budget, scope.settings);
    let state = start;
    let refused: Refusal | null = null;
    questions.forEach((q, i) => {
      const weakParts = new Set(marked[i].filter((p) => fast || across.has(`${q.id}:${p.label}`)).map((p) => p.label));
      // A set's own served time stands in for each question's, so the set is weighed as one sitting.
      const out = check(state, scope.settings, { questionId: q.id, parts: marked[i], now, budgetMarks: budget, servedAt: servedAt ?? now - 86_400_000, weakParts });
      state = out.state;
      refused ??= out.refused;
    });
    return { next: state === start ? null : state, result: { memos: Object.fromEntries(questions.map((q) => [q.id, state.q[q.id]])), refused } };
  });
}

/**
 * Bank: the marks that count are each part's first try, added up as parts are tried. Only a stored
 * mark this rule wrote first (`k: 1`) is filled in; a mark stored before (a pre-rule first check,
 * or a question whose memo was forgotten) is never raised. The sum of first tries never falls.
 */
export async function keepFirstParts(userId: string, questionId: string, memo: QuestionMemo | undefined, max: number): Promise<void> {
  if (memo?.k !== 1) return;
  const got = countedMarks(memo);
  await prisma.$executeRaw`
    INSERT INTO "ResMark" ("id", "userId", "questionId", "best", "max", "tries", "updatedAt")
    VALUES (${randomUUID()}, ${userId}, ${questionId}, ${got}, ${max}, 1, now())
    ON CONFLICT ("userId", "questionId") DO UPDATE SET
      "best" = GREATEST("ResMark"."best", EXCLUDED."best"),
      "max" = EXCLUDED."max",
      "updatedAt" = now()`;
}

/**
 * Views for the browser under the rule: each part cut to its stage. A trial counts a worked
 * solution only when one is opened in full (not for mark-scheme lines); past its share the
 * solution is the trial's note and the part stays at the step before.
 */
export async function revealViews(
  scope: RevealScope,
  trial: TrialScope | null,
  results: QuestionResult[],
  questions: Question[],
  memos: Record<string, QuestionMemo | undefined>,
): Promise<ViewResult[]> {
  const views = results.map((r, i) => revealView(toViewResult(r, questions[i]), memos[r.id], scope.settings, { mastery: questions[i].mode === "mastery" }));
  if (!trial) return views;
  const opened = questions.filter((q, i) => views[i].parts.some((p) => p.reveal?.stage === "full"));
  if (opened.length === 0) return views;
  const allowed = await solutionsAllowed(scope.userId, trial, opened);
  const note = `<p><strong>${trial.message}</strong> <a href="${trial.href}">See your choices</a></p>`;
  return views.map((view, i) => {
    if (allowed.has(view.id) || !opened.includes(questions[i])) return view;
    // Back to the step before the full solution, with the trial's note in its place.
    const memo = memos[view.id];
    const before: QuestionMemo | undefined = memo && {
      ...memo,
      p: Object.fromEntries(Object.entries(memo.p).map(([label, m]) => [label, m.r === "g" ? { ...m, r: "s" as const, f: undefined } : { ...m, f: undefined }])),
    };
    const back = revealView(toViewResult(results[i], questions[i]), before, scope.settings, { mastery: questions[i].mode === "mastery" });
    return {
      ...back,
      parts: back.parts.map((part, j) =>
        view.parts[j].reveal?.stage === "full" ? { ...part, solutionHtml: note, reveal: { ...part.reveal!, stage: "full" as const, withheld: true } } : part,
      ),
    };
  });
}

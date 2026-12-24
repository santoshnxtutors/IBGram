import "server-only";

import { prisma } from "@/lib/db";

import { accessTo, grantsOpening, type HeldGrant } from "./access";
import { applyCredits, effectivePrice, onSale, withinWindow, type Credit, type Credited, type EffectivePrice } from "./offer";
import { usdFrom } from "./pricing";
import { scopeFor, type ProductDetails } from "./types";

/**
 * What one buyer pays for one product today, and whether they may buy it.
 *
 * Upgrades, for the difference:
 *  - MYP Standard to Extended (found by pool, tier and years): Extended less
 *    Standard's price, ending when the Standard access would have.
 *  - Any product listing `details.upgradeFrom` (DP SL to HL): a buyer with a
 *    live grant on one of those slugs, bought directly (not through a bundle
 *    or a seat), pays this price less what they actually paid for it; the new
 *    access ends when the held one would have.
 *
 * Trial credit: `details.creditFrom` takes a paid trial (within its window)
 * off the price. Credits add up, capped so at least one dollar is paid, and
 * never apply to licences. Each credit is used once: the order that uses it
 * keeps its slug in `upgradeFrom` (comma-separated), so a second purchase
 * finds it spent.
 *
 * Asked by the price shown, the checkout and nothing else; fulfilment only
 * reads the date the order kept.
 */

export type Upgrade = { fromSlug: string; fromTitle: string; creditUsd: number; until: Date | null };

type Money = number | string | { toString(): string };
type Buyable = { id?: string; slug: string; kind: string; title?: string; subject: string | null; priceUsd: Money; accessDays?: number; details: ProductDetails };

const yearsKey = (details: ProductDetails | null | undefined) => [...(details?.years ?? [])].sort().join("+");
const DAY = 86_400_000;
const shortTitle = (title: string) => title.split(":")[0];

/** MYP: Extended for the difference while holding Standard for the same years. Unchanged since it was written. */
async function standardUpgrade(userId: string, product: Buyable, now: Date): Promise<Upgrade | null> {
  if (product.kind !== "suite" || product.details.tier === "standard") return null;
  const pool = product.details.pool ?? product.slug;
  const siblings = await prisma.resProduct.findMany({
    where: { kind: "suite", subject: product.subject, OR: [{ slug: pool }, { details: { path: ["pool"], equals: pool } }] },
    select: { slug: true, kind: true, title: true, priceUsd: true, details: true },
  });
  const counterpart = siblings.find((s) => {
    const d = s.details as ProductDetails | null;
    return d?.tier === "standard" && yearsKey(d) === yearsKey(product.details);
  });
  if (!counterpart) return null;
  const grant = await accessTo(userId, counterpart);
  // Not worth an upgrade with under a day left: buy Extended outright.
  if (!grant || (grant.until && grant.until.getTime() - now.getTime() < DAY)) return null;
  const full = effectivePrice(product, now).priceUsd;
  const credit = Math.min(effectivePrice({ priceUsd: counterpart.priceUsd, details: counterpart.details as ProductDetails }, now).priceUsd, full - 1);
  if (!(credit > 0)) return null;
  return { fromSlug: counterpart.slug, fromTitle: shortTitle(counterpart.title), creditUsd: credit, until: grant.until };
}

/** What an order actually paid, in dollars (converted back at the day's rate); null when it cannot be told. */
async function paidUsd(order: { amount: Money; currency: string; paidAt: Date | null; createdAt: Date }): Promise<number | null> {
  return usdFrom(Number(order.amount), order.currency, order.paidAt ?? order.createdAt).catch(() => null);
}

/** Has an earlier paid order of this buyer already used the credit from `slug`? */
async function creditSpent(userId: string, slug: string): Promise<boolean> {
  const rows = await prisma.resOrder.findMany({
    where: { userId, status: "paid", upgradeFrom: { contains: slug } },
    select: { upgradeFrom: true },
  });
  return rows.some((row) => (row.upgradeFrom ?? "").split(",").includes(slug));
}

/** `details.upgradeFrom`: the best live direct grant on one of the slugs, credited at what was paid for it. */
async function listedUpgrade(userId: string, product: Buyable, now: Date): Promise<Upgrade | null> {
  const slugs = product.details.upgradeFrom ?? [];
  if (slugs.length === 0) return null;
  const from = await prisma.resProduct.findMany({ where: { slug: { in: slugs } }, select: { slug: true, kind: true, title: true, priceUsd: true, details: true } });
  const held = await prisma.resAccess.findMany({
    // Direct only: a bundle (an exam pass, a trial) or a seat on someone else's licence is not an upgrade path.
    where: { userId, scope: { in: from.map(scopeFor) }, revokedAt: null, source: { not: "seat" }, OR: [{ validUntil: null }, { validUntil: { gt: now } }] },
    select: { scope: true, validUntil: true, orderId: true },
  });
  // Not worth an upgrade with under a day left.
  const usable = held.filter((g) => !g.validUntil || g.validUntil.getTime() - now.getTime() >= DAY);
  if (usable.length === 0) return null;
  const best = usable.reduce((a, b) => (a.validUntil === null ? a : b.validUntil === null ? b : a.validUntil >= b.validUntil ? a : b));
  const source = from.find((p) => scopeFor(p) === best.scope);
  if (!source) return null;
  const order = best.orderId
    ? await prisma.resOrder.findFirst({ where: { id: best.orderId, status: "paid" }, select: { amount: true, currency: true, paidAt: true, createdAt: true } })
    : null;
  // Paid: what they paid. Granted by staff (no order), or a rate we cannot find: that product's price today.
  const credit = (order ? await paidUsd(order) : null) ?? effectivePrice({ priceUsd: source.priceUsd, details: source.details as ProductDetails }, now).priceUsd;
  if (!(credit > 0)) return null;
  return { fromSlug: source.slug, fromTitle: shortTitle(source.title), creditUsd: credit, until: best.validUntil };
}

export async function upgradeFor(userId: string, product: Buyable, now: Date = new Date()): Promise<Upgrade | null> {
  return product.details.upgradeFrom?.length ? listedUpgrade(userId, product, now) : standardUpgrade(userId, product, now);
}

/** `details.creditFrom`: each paid trial within its window, at what was paid, unless an earlier order already used it. */
async function trialCredits(userId: string, product: Buyable, now: Date): Promise<Credit[]> {
  const out: Credit[] = [];
  for (const rule of product.details.creditFrom ?? []) {
    if (await creditSpent(userId, rule.slug)) continue;
    const order = await prisma.resOrder.findFirst({
      where: { userId, status: "paid", seats: null, product: { slug: rule.slug }, paidAt: { gte: new Date(now.getTime() - rule.withinDays * DAY) } },
      orderBy: { paidAt: "desc" },
      select: { amount: true, currency: true, paidAt: true, createdAt: true },
    });
    if (!order?.paidAt || !withinWindow(order.paidAt, rule.withinDays, now)) continue;
    const usd = await paidUsd(order);
    if (usd && usd > 0) out.push({ kind: "trial", slug: rule.slug, label: "Your 7-day trial", usd });
  }
  return out;
}

/** Has this buyer had a trial of this course already (bought, paid by a parent, or granted)? */
export async function trialUsed(userId: string, course: string): Promise<boolean> {
  const trials = await prisma.resProduct.findMany({ where: { details: { path: ["trial", "course"], equals: course } }, select: { id: true, slug: true, kind: true } });
  if (trials.length === 0) return false;
  const [granted, paid] = await Promise.all([
    prisma.resAccess.count({ where: { userId, scope: { in: trials.map(scopeFor) } } }),
    prisma.resOrder.count({ where: { userId, status: "paid", productId: { in: trials.map((t) => t.id) } } }),
  ]);
  return granted + paid > 0;
}

/**
 * "You already have this": a live grant that opens the product, except a
 * trial's (buying the course after a trial is the point of one) and an exam
 * pass's when buying the full-length course. A bundle is had when every
 * product it includes is. Buying a trial counts every grant.
 */
export async function alreadyHas(userId: string, product: Buyable): Promise<boolean> {
  const counts = async (target: { slug: string; kind: string }): Promise<boolean> => {
    const grants = await grantsOpening(userId, target);
    if (grants.length === 0) return false;
    if (product.details.trial) return true;
    const sources = await sourcesOf(grants);
    return grants.some((g) => {
      const d = sources.get(g.scope);
      if (g.scope === scopeFor(product)) return true;
      if (d?.trial) return false;
      if (d?.accessUntil && !product.details.accessUntil) return false;
      return true;
    });
  };
  if (await counts(product)) return true;
  const includes = product.details.includes ?? [];
  if (product.kind !== "bundle" || includes.length === 0) return false;
  for (const slug of includes) if (!(await counts({ slug, kind: "suite" }))) return false;
  return true;
}

async function sourcesOf(grants: HeldGrant[]): Promise<Map<string, ProductDetails>> {
  const slugs = grants.map((g) => g.scope).filter((s) => s.startsWith("product:")).map((s) => s.slice(8));
  const rows = slugs.length ? await prisma.resProduct.findMany({ where: { slug: { in: slugs } }, select: { slug: true, details: true } }) : [];
  return new Map(rows.map((r) => [`product:${r.slug}`, (r.details ?? {}) as ProductDetails]));
}

/**
 * Why this product cannot be bought by one login now, or null. Checked by
 * every checkout (Buy, pay links); the pages hide what this refuses.
 */
export async function saleRefusal(userId: string | null, product: Buyable, options: { asLicence?: boolean; now?: Date } = {}): Promise<string | null> {
  const now = options.now ?? new Date();
  if (product.kind === "pass") return "The All-Access Pass is no longer sold. The Family Pass opens every course for two children.";
  if (!onSale(product, now)) return "This exam pass is no longer on sale. Choose the full course instead.";
  if (product.details.family && !options.asLicence) return "The Family Pass is bought for two children at once. Use the Family Pass box on its page.";
  if (userId && product.details.trial && (await trialUsed(userId, product.details.trial.course))) {
    return "You have already had a trial of this course. Your trial price comes off the full course if you buy within the window.";
  }
  return null;
}

export type Offer = EffectivePrice &
  Credited & {
    /** The upgrade (SL to HL, Standard to Extended), when one applies: its end date carries to the new access. */
    upgrade: Upgrade | null;
    /** Comma-separated credit slugs, kept on the order so each credit is used once. */
    spent: string | null;
  };

/** This buyer's single-login price today: today's price, less every credit they hold. `userId` null: no credits. */
export async function offerFor(userId: string | null, product: Buyable, now: Date = new Date()): Promise<Offer> {
  const price = effectivePrice(product, now);
  const upgrade = userId ? await upgradeFor(userId, product, now).catch(() => null) : null;
  const trials = userId ? await trialCredits(userId, product, now).catch(() => []) : [];
  const lines: Credit[] = [
    ...(upgrade ? [{ kind: "upgrade" as const, slug: upgrade.fromSlug, label: `Your ${upgrade.fromTitle}`, usd: upgrade.creditUsd }] : []),
    ...trials,
  ];
  const credited = applyCredits(price.priceUsd, lines);
  const used = credited.credits.map((c) => c.slug);
  return {
    ...price,
    ...credited,
    // An upgrade whose credit the cap dropped is no upgrade: the access runs its own length.
    upgrade: upgrade && used.includes(upgrade.fromSlug) ? upgrade : null,
    spent: used.length ? used.join(",") : null,
  };
}

/** The price this buyer pays: the product's, less any upgrade credit. */
export function upgradedPrice<T extends { priceUsd: Money }>(product: T, upgrade: Upgrade | null): T & { priceUsd: number } {
  return { ...product, priceUsd: Math.round((Number(product.priceUsd) - (upgrade?.creditUsd ?? 0)) * 100) / 100 };
}

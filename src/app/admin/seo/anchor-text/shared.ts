/**
 * Anchor-text rules, pure.
 *
 * Same reason as the cluster module next door: `"use server"` may export only
 * async functions and `page.tsx` only the route contract, so what the server
 * action, the page and the client form all need lives here — with no
 * `server-only`, so the client import is safe, and no Prisma, so it is
 * testable without a database.
 */

/**
 * Collapse a stored or submitted anchor to the form that is compared.
 *
 * Whitespace is collapsed because `PageInternalLink.anchorText` is written by
 * several generators over several years and "IB  tutors" and "IB tutors" are
 * the same anchor to a search engine and to a reader. Case is preserved — the
 * anchor is rendered as typed — and only the comparison key lowercases.
 */
export function normaliseAnchor(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

export function anchorKey(raw: string | null | undefined): string {
  return normaliseAnchor(raw).toLowerCase();
}

export const MAX_ANCHOR_LENGTH = 160;

/**
 * Which variants compete with each other.
 *
 * A rotation is per DESTINATION, not per cluster: over-optimisation is "every
 * link pointing at /ib-tutor-gurgaon/ says the same thing", and two variants
 * aimed at different pages are not competing at all. A variant with no target
 * path falls back to its cluster, which is the widest honest grouping — it is
 * a pool of phrasings for whatever that cluster points at.
 */
export function rotationGroupKey(variant: {
  targetPath: string | null;
  keywordClusterId: string | null;
}): string {
  const target = variant.targetPath?.trim().toLowerCase();
  if (target) return `path:${target}`;
  return `cluster:${variant.keywordClusterId ?? "none"}`;
}

/**
 * The share of a destination's links each active variant takes.
 *
 * Returns a fraction in 0..1 per variant id. Inactive variants are excluded
 * from both the numerator and the denominator — they are not in the rotation,
 * so counting them would understate everybody else's share and hide the
 * problem this number exists to show.
 *
 * A non-positive weight is treated as 0 and gets no share. Prisma's column is
 * a plain Int with no check constraint, so a 0 or a negative can be stored;
 * dividing by a total that includes them would be arithmetic nobody could
 * explain.
 */
export function rotationShares(
  variants: ReadonlyArray<{
    id: string;
    weight: number;
    isActive: boolean;
    targetPath: string | null;
    keywordClusterId: string | null;
  }>,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const variant of variants) {
    if (!variant.isActive) continue;
    const weight = Math.max(0, variant.weight);
    if (weight === 0) continue;
    const group = rotationGroupKey(variant);
    totals.set(group, (totals.get(group) ?? 0) + weight);
  }

  const out = new Map<string, number>();
  for (const variant of variants) {
    if (!variant.isActive) continue;
    const weight = Math.max(0, variant.weight);
    const total = totals.get(rotationGroupKey(variant)) ?? 0;
    out.set(variant.id, total > 0 ? weight / total : 0);
  }
  return out;
}

/**
 * Above this share of one destination's rotation, an anchor reads as exact-match
 * stuffing rather than as natural linking.
 *
 * ponytail: a flat threshold, not a model. Google publishes no number and
 * nobody here can measure one, so this is a review prompt — the surface says
 * "look at this", never "this is a penalty". Make it per-cluster if a real
 * signal ever justifies the extra column.
 */
export const EXACT_MATCH_CEILING = 0.4;

/** Variants taking more than the ceiling, and alone in doing so. */
export function overUsedVariants(
  variants: ReadonlyArray<{
    id: string;
    weight: number;
    isActive: boolean;
    targetPath: string | null;
    keywordClusterId: string | null;
  }>,
): Set<string> {
  const shares = rotationShares(variants);
  const out = new Set<string>();

  // Counted per group: a destination with ONE active variant is at 100% by
  // definition, and flagging that as over-optimisation would mean the console
  // shouts at every new destination on the day it is created. The honest
  // reading of a single variant is "no rotation yet", which the surface says
  // in its own column instead.
  const groupSizes = new Map<string, number>();
  for (const variant of variants) {
    if (!variant.isActive || Math.max(0, variant.weight) === 0) continue;
    const group = rotationGroupKey(variant);
    groupSizes.set(group, (groupSizes.get(group) ?? 0) + 1);
  }

  for (const variant of variants) {
    if (!variant.isActive) continue;
    const group = rotationGroupKey(variant);
    if ((groupSizes.get(group) ?? 0) < 2) continue;
    if ((shares.get(variant.id) ?? 0) > EXACT_MATCH_CEILING) out.add(variant.id);
  }
  return out;
}

export type LiveAnchor = { anchorText: string; count: number };

/**
 * What the site actually says, against what this surface declares.
 *
 * `live` is a `groupBy` over `PageInternalLink.anchorText` — the anchors
 * really rendered on published pages. The two lists are different facts and
 * the surface is only useful if it shows both: a declared variant nothing uses
 * is a plan nobody executed, and a heavily used anchor nobody declared is the
 * rotation happening by accident.
 */
export function reconcileAnchors(
  declared: ReadonlyArray<{ anchorText: string }>,
  live: ReadonlyArray<LiveAnchor>,
): {
  liveCountFor: Map<string, number>;
  undeclared: LiveAnchor[];
  declaredUnused: number;
} {
  const liveByKey = new Map<string, number>();
  for (const row of live) {
    const key = anchorKey(row.anchorText);
    if (!key) continue;
    liveByKey.set(key, (liveByKey.get(key) ?? 0) + row.count);
  }

  const declaredKeys = new Set<string>();
  const liveCountFor = new Map<string, number>();
  let declaredUnused = 0;
  for (const variant of declared) {
    const key = anchorKey(variant.anchorText);
    declaredKeys.add(key);
    const count = liveByKey.get(key) ?? 0;
    liveCountFor.set(key, count);
    if (count === 0) declaredUnused += 1;
  }

  const undeclared = live
    .map((row) => ({ anchorText: normaliseAnchor(row.anchorText), count: row.count }))
    .filter((row) => row.anchorText && !declaredKeys.has(anchorKey(row.anchorText)))
    .sort((a, b) => b.count - a.count || a.anchorText.localeCompare(b.anchorText));

  return { liveCountFor, undeclared, declaredUnused };
}

export function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/** What every action on this surface hands back to the form. */
export type SeoActionResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * A target path the site could actually link to.
 *
 * Site-internal only: an anchor variant names a phrasing for one of OUR pages,
 * and an absolute URL here would be a rotation pointing somewhere we do not
 * control. Empty is allowed and means "whatever this cluster points at".
 */
export function targetPathProblem(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (!value.startsWith("/")) return "A target path starts with / — it is a path on this site, not a full URL.";
  if (/\s/.test(value)) return "A target path cannot contain spaces.";
  if (value.length > 300) return "Keep the target path under 300 characters.";
  return null;
}

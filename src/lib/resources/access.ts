import "server-only";

import { prisma } from "@/lib/db";

import { scopeFor, type ProductDetails } from "./types";

/**
 * Who may open what. A `ResAccess` row grants its scope ("all", or
 * "product:<slug>") until `validUntil`; a revoked or expired row grants
 * nothing. Every paid page AND every server action asks this, on every
 * request: hiding a button is not a gate.
 */

const live = () => ({ revokedAt: null, OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }] });

/**
 * Bundles: one purchase (one grant, "product:<bundle>") that opens several
 * products. Read on every check, so a bundle bought, seated on a licence,
 * renewed or revoked behaves exactly like any product. Drafts count too: a
 * bundle taken off sale still opens what its buyers paid for.
 *
 * Not only bundles: any product whose `details.includes` lists slugs opens
 * them the same way (DP HL lists its SL, so HL includes SL).
 */
let bundleCache: { at: number; map: Map<string, string[]> } | null = null;
export async function bundles(): Promise<Map<string, string[]>> {
  if (bundleCache && Date.now() - bundleCache.at < 60_000) return bundleCache.map;
  const rows = await prisma.resProduct.findMany({ select: { slug: true, details: true } });
  bundleCache = { at: Date.now(), map: includesMap(rows) };
  return bundleCache.map;
}

/** slug -> the slugs it includes, for every product that includes any. Pure, for tests. */
export function includesMap(rows: { slug: string; details: unknown }[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const includes = ((row.details as ProductDetails | null)?.includes ?? []).filter((s): s is string => typeof s === "string" && s !== row.slug);
    if (includes.length) map.set(row.slug, includes);
  }
  return map;
}

/** The scopes that open a product: its own, the pass, and every bundle that includes it. */
export function scopesOpening(product: { slug: string; kind: string }, map: Map<string, string[]>): string[] {
  const viaBundles = [...map].filter(([, includes]) => includes.includes(product.slug)).map(([slug]) => `product:${slug}`);
  return [...new Set(["all", scopeFor(product), ...viaBundles])];
}

export type Grant = { until: Date | null; source: string };

export async function accessTo(userId: string, product: { slug: string; kind: string }): Promise<Grant | null> {
  const scopes = scopesOpening(product, await bundles());
  const rows = await prisma.resAccess.findMany({
    where: { userId, scope: { in: scopes }, ...live() },
    select: { validUntil: true, source: true },
  });
  if (rows.length === 0) return null;
  // The longest-lasting grant wins; no end date beats any date.
  const forever = rows.find((row) => row.validUntil === null);
  if (forever) return { until: null, source: forever.source };
  const best = rows.reduce((a, b) => ((a.validUntil?.getTime() ?? 0) >= (b.validUntil?.getTime() ?? 0) ? a : b));
  return { until: best.validUntil, source: best.source };
}

export type HeldGrant = { scope: string; until: Date | null; source: string; orderId: string | null };

/** Every live grant that opens this product, one row each: who gave it and the order that paid, for credits and "already yours". */
export async function grantsOpening(userId: string, product: { slug: string; kind: string }): Promise<HeldGrant[]> {
  const scopes = scopesOpening(product, await bundles());
  const rows = await prisma.resAccess.findMany({
    where: { userId, scope: { in: scopes }, ...live() },
    select: { scope: true, validUntil: true, source: true, orderId: true },
  });
  return rows.map((row) => ({ scope: row.scope, until: row.validUntil, source: row.source, orderId: row.orderId }));
}

/** Every live grant a user holds, by scope, for My Resources. */
export async function grantsOf(userId: string): Promise<Map<string, Date | null>> {
  const [held, map] = await Promise.all([
    prisma.resAccess.findMany({ where: { userId, ...live() }, select: { scope: true, validUntil: true } }),
    bundles(),
  ]);
  // A bundle's grant also stands for each product it includes.
  const rows = held.flatMap((row) => [row, ...((row.scope.startsWith("product:") ? map.get(row.scope.slice(8)) : undefined) ?? []).map((slug) => ({ scope: `product:${slug}`, validUntil: row.validUntil }))]);
  const out = new Map<string, Date | null>();
  for (const row of rows) {
    const had = out.get(row.scope);
    if (had === null) continue;
    if (row.validUntil === null || had === undefined || row.validUntil > had) out.set(row.scope, row.validUntil);
  }
  return out;
}

/** Does this map of grants open this product? `undefined` no, `null` with no end, else until when. */
export function opens(grants: Map<string, Date | null>, product: { slug: string; kind: string }): Date | null | undefined {
  const held = ["all", scopeFor(product)].filter((scope) => grants.has(scope)).map((scope) => grants.get(scope) ?? null);
  if (held.length === 0) return undefined;
  if (held.includes(null)) return null;
  return (held as Date[]).reduce((a, b) => (a > b ? a : b));
}

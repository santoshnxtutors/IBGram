import "server-only";

import { prisma } from "@/lib/db";

import { scopeFor } from "./types";

/**
 * Who may open what. A `ResAccess` row grants its scope ("all", or
 * "product:<slug>") until `validUntil`; a revoked or expired row grants
 * nothing. Every paid page AND every server action asks this, on every
 * request: hiding a button is not a gate.
 */

const live = () => ({ revokedAt: null, OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }] });

export type Grant = { until: Date | null; source: string };

export async function accessTo(userId: string, product: { slug: string; kind: string }): Promise<Grant | null> {
  const scopes = [...new Set(["all", scopeFor(product)])];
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

/** Every live grant a user holds, by scope, for My Resources. */
export async function grantsOf(userId: string): Promise<Map<string, Date | null>> {
  const rows = await prisma.resAccess.findMany({ where: { userId, ...live() }, select: { scope: true, validUntil: true } });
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

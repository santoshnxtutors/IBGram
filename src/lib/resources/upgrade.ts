import "server-only";

import { prisma } from "@/lib/db";

import { accessTo } from "./access";
import type { ProductDetails } from "./types";

/**
 * Standard to Extended, for the difference. A student who holds a Standard
 * maths product and buys the Extended one for the same years pays Extended
 * minus Standard, and the Extended access ends when their Standard access
 * would have: an upgrade, not a new year. Asked by the price shown, the
 * checkout and nothing else; fulfilment only reads the date the order kept.
 */

export type Upgrade = { fromSlug: string; fromTitle: string; creditUsd: number; until: Date | null };

type Buyable = { slug: string; kind: string; subject: string | null; priceUsd: number | string | { toString(): string }; details: ProductDetails };

const yearsKey = (details: ProductDetails | null | undefined) => [...(details?.years ?? [])].sort().join("+");

export async function upgradeFor(userId: string, product: Buyable): Promise<Upgrade | null> {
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
  if (!grant || (grant.until && grant.until.getTime() - Date.now() < 86_400_000)) return null;
  const full = Number(product.priceUsd);
  const credit = Math.min(Number(counterpart.priceUsd), full - 1);
  if (!(credit > 0)) return null;
  return { fromSlug: counterpart.slug, fromTitle: counterpart.title.split(":")[0], creditUsd: credit, until: grant.until };
}

/** The price this buyer pays: the product's, less any upgrade credit. */
export function upgradedPrice<T extends { priceUsd: number | string | { toString(): string } }>(product: T, upgrade: Upgrade | null): T & { priceUsd: number } {
  return { ...product, priceUsd: Math.round((Number(product.priceUsd) - (upgrade?.creditUsd ?? 0)) * 100) / 100 };
}

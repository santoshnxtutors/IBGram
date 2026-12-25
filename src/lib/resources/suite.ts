import "server-only";

import { prisma } from "@/lib/db";

import { accessTo, type Grant } from "./access";
import { readSuite, type SuiteContent } from "./suite-tree";
import type { ProductDetails } from "./types";

/**
 * Opening a suite. One subject's questions live once, on the pool product
 * (MYP 4–5 Extended Maths). Year products (MYP 4, MYP 5) sell part of it:
 * `details.pool` names the pool and `details.years` the years they open.
 *
 * A student's years are the union over every product of that pool they hold,
 * so MYP 4 bought in Grade 9 and MYP 5 bought in Grade 10 add up to the
 * combo. Asked on every page and every action: years gate the server query,
 * never only the screen.
 *
 * Maths is also sold in two tiers from the same pool. A product with
 * `details.tier: "standard"` opens everything but Extended-only topics,
 * questions and mocks; any other product of the pool opens Extended. Tiers
 * add up like years: Standard plus an Extended product is Extended.
 */

export type OpenSuite = {
  /** The product in the URL. */
  product: { id: string; slug: string; kind: string; title: string; status: string; details: ProductDetails; programme: string; code: string | null };
  /** The product that holds the questions and the tree (itself, for a combo). */
  pool: { id: string; slug: string; title: string; subject: string | null; programme: string; code: string | null; details?: ProductDetails };
  suite: SuiteContent;
  /** Years this student may open (MYP 4–5, DP 1–2), sorted; empty means locked. */
  years: number[];
  /** Whether Extended-only content is open: false for a holder of Standard products only. */
  extended: boolean;
  /** The longest grant among the products that gave those years. */
  until: Date | null;
  /** Every sibling product of this pool, for "Add MYP 5" and "Move to Extended" upsells. */
  family: { slug: string; title: string; years: number[]; tier: "standard" | "extended"; held: boolean; status: string }[];
};

const pick = { id: true, slug: true, kind: true, title: true, status: true, details: true, content: true, subject: true, programme: true, code: true } as const;

function yearsOf(details: unknown): number[] {
  const years = (details as ProductDetails | null)?.years;
  // MYP years 4 and 5; DP years 1 and 2.
  return Array.isArray(years) ? years.filter((y) => y === 4 || y === 5 || y === 1 || y === 2) : [];
}

function tierOf(details: unknown): "standard" | "extended" {
  return (details as ProductDetails | null)?.tier === "standard" ? "standard" : "extended";
}

function poolSlugOf(product: { slug: string; details: unknown }): string {
  const pool = (product.details as ProductDetails | null)?.pool;
  return typeof pool === "string" && pool ? pool : product.slug;
}

/** `null`: no such suite. Otherwise the suite, with `years` empty when this student holds none of it. */
export async function openSuite(userId: string | null, slug: string): Promise<OpenSuite | null> {
  const product = await prisma.resProduct.findFirst({ where: { slug, kind: "suite" }, select: pick });
  if (!product) return null;
  const poolSlug = poolSlugOf(product);
  const pool = poolSlug === product.slug ? product : await prisma.resProduct.findFirst({ where: { slug: poolSlug, kind: "suite" }, select: pick });
  if (!pool) return null;

  // Siblings: the pool itself and every suite that points at it.
  const siblings = await prisma.resProduct.findMany({
    where: { kind: "suite", OR: [{ slug: pool.slug }, { details: { path: ["pool"], equals: pool.slug } }] },
    select: { slug: true, kind: true, title: true, status: true, details: true, position: true },
    orderBy: [{ position: "asc" }],
  });

  const years = new Set<number>();
  let extended = false;
  let until: Date | null | undefined;
  const family: OpenSuite["family"] = [];
  for (const sibling of siblings) {
    const grant: Grant | null = userId ? await accessTo(userId, sibling) : null;
    const own = yearsOf(sibling.details);
    const tier = tierOf(sibling.details);
    if (grant) {
      own.forEach((y) => years.add(y));
      if (tier === "extended") extended = true;
      if (until !== null) until = grant.until === null ? null : !until || grant.until > until ? grant.until : until;
    }
    family.push({ slug: sibling.slug, title: sibling.title, years: own, tier, held: !!grant, status: sibling.status });
  }

  return {
    product: { ...product, details: (product.details ?? {}) as ProductDetails },
    pool: { id: pool.id, slug: pool.slug, title: pool.title, subject: pool.subject, programme: pool.programme, code: pool.code, details: (pool.details ?? {}) as ProductDetails },
    suite: readSuite(pool.content),
    years: [...years].sort(),
    extended,
    until: until ?? null,
    family,
  };
}

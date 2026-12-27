import "server-only";

import type { Prisma } from "@prisma/client";
import { unstable_cache } from "next/cache";

import { prisma } from "@/lib/db";

import type { CountRow } from "./library-shape";
import type { CatalogueItem, ProductDetails, ResourceKind } from "./types";

/**
 * The public catalogue: published products and their question counts, and
 * nothing else. `content` and the questions never come through here, so a
 * page built from this cannot leak a paid answer.
 *
 * Cached for five minutes under the `resources` tag; the admin screens
 * revalidate the tag on every change, so an edit shows at once.
 */

export const RESOURCES_TAG = "resources";

const select = {
  id: true,
  slug: true,
  kind: true,
  programme: true,
  subject: true,
  level: true,
  code: true,
  title: true,
  summary: true,
  description: true,
  details: true,
  priceInr: true,
  priceUsd: true,
  accessDays: true,
  position: true,
  seoTitle: true,
  metaDescription: true,
  updatedAt: true,
} as const;

async function read(where: Prisma.ResProductWhereInput): Promise<CatalogueItem[]> {
  const [products, counts] = await Promise.all([
    prisma.resProduct.findMany({ where, orderBy: [{ position: "asc" }, { title: "asc" }], select }),
    prisma.resQuestion.groupBy({
      by: ["productId"],
      where: { status: "published", product: where },
      _count: { _all: true },
    }),
  ]);
  const count = new Map(counts.map((row) => [row.productId, row._count._all]));
  return products.map((p) => ({
    ...p,
    kind: p.kind as ResourceKind,
    details: (p.details && typeof p.details === "object" ? p.details : {}) as ProductDetails,
    priceUsd: Number(p.priceUsd),
    updatedAt: p.updatedAt.toISOString(),
    questionCount: count.get(p.id) ?? 0,
  }));
}

const cached = unstable_cache(() => read({ status: "published" }), ["resources-catalogue-v1"], {
  revalidate: 300,
  tags: [RESOURCES_TAG],
});

const cachedCounts = unstable_cache(
  async (): Promise<CountRow[]> => {
    const rows = await prisma.resQuestion.groupBy({
      by: ["productId", "year", "extended"],
      where: { status: "published", product: { kind: "suite" } },
      _count: { _all: true },
    });
    return rows.map((row) => ({ productId: row.productId, year: row.year, extended: row.extended, count: row._count._all }));
  },
  ["resources-course-counts-v1"],
  { revalidate: 300, tags: [RESOURCES_TAG] },
);

/** Every course's questions by year and tier, so a one-year or Standard product can say how many it opens. Never throws. */
export async function courseCounts(): Promise<CountRow[]> {
  return cachedCounts().catch(() => []);
}

/**
 * Products by slug WHATEVER their status, for people who already paid: an
 * admin moving a product to draft takes it off the shelf, not out of a
 * buyer's hands. Callers must check access before showing anything.
 */
export async function productsBySlug(slugs: string[]): Promise<CatalogueItem[]> {
  return slugs.length ? read({ slug: { in: slugs } }) : [];
}

/** Published products, or an empty list when the database cannot answer. Never throws. */
export async function listCatalogue(): Promise<CatalogueItem[]> {
  return cached().catch(() => []);
}

export async function catalogueItem(slug: string): Promise<CatalogueItem | null> {
  return (await listCatalogue()).find((item) => item.slug === slug) ?? null;
}

export const PROGRAMME_ORDER = ["IB DP", "MYP", "IGCSE", "IB · IGCSE", "All"];

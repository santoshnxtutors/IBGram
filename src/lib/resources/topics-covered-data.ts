import "server-only";

import { unstable_cache } from "next/cache";

import { prisma } from "@/lib/db";

import { RESOURCES_TAG, listCatalogue } from "./catalogue";
import { outlineFrom, poolOf, topicsCovered, type TopicSource, type TopicsCovered } from "./topics-covered";
import type { CatalogueItem } from "./types";

/**
 * The rows behind "Topics covered", for every pool on sale, in three queries
 * (the pools' trees, practice counts, mock papers) and cached like the
 * catalogue: five minutes under the `resources` tag, so an admin change shows
 * at once. Only topic names, flags and counts are kept: no question text,
 * answer or solution is ever read here.
 */

async function read(): Promise<Record<string, TopicSource>> {
  const all = await listCatalogue();
  const poolSlugs = [...new Set(all.filter((item) => item.kind === "suite").map(poolOf))];
  if (!poolSlugs.length) return {};
  const pools = await prisma.resProduct.findMany({ where: { kind: "suite", slug: { in: poolSlugs } }, select: { id: true, slug: true, content: true } });
  const ids = pools.map((p) => p.id);
  const [practice, papers] = await Promise.all([
    prisma.resQuestion.groupBy({
      by: ["productId", "topic", "year", "extended", "paper"],
      where: { productId: { in: ids }, status: "published", mode: { not: "paper" }, topic: { not: null } },
      _count: { _all: true },
    }),
    prisma.resQuestion.groupBy({
      by: ["productId", "mock"],
      where: { productId: { in: ids }, status: "published", mode: "paper", mock: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const out: Record<string, TopicSource> = {};
  for (const pool of pools) {
    const outline = outlineFrom(pool.content);
    const withQuestions = new Set(papers.filter((row) => row.productId === pool.id && row._count._all > 0).map((row) => row.mock));
    out[pool.slug] = {
      branches: outline.branches,
      practice: practice
        .filter((row) => row.productId === pool.id && row.topic)
        .map((row) => ({ topic: row.topic!, year: row.year, extended: row.extended, paper: row.paper, count: row._count._all })),
      mocks: outline.mocks.filter((mock) => withQuestions.has(mock.key)),
    };
  }
  return out;
}

// v2: sub-topics became { title, extended } (were plain titles); a new key so no old cached shape is read.
const cached = unstable_cache(read, ["resources-topics-v2"], { revalidate: 300, tags: [RESOURCES_TAG] });

/** "Topics covered" for one sales page; null when there is nothing to show or the database cannot answer. Never throws. */
export async function topicsCoveredFor(item: CatalogueItem, all: readonly CatalogueItem[]): Promise<TopicsCovered> {
  if (item.kind !== "suite" && item.kind !== "bundle" && item.kind !== "pass") return null;
  try {
    return topicsCovered(item, all, await cached());
  } catch {
    return null;
  }
}

import "server-only";

import { unstable_cache } from "next/cache";

import { prisma } from "@/lib/db";

import { RESOURCES_TAG, listCatalogue } from "./catalogue";
import { outlineFrom, poolOf, topicsCovered, type TopicSource, type TopicsCovered } from "./topics-covered";
import type { CatalogueItem } from "./types";

/**
 * The rows behind "At a glance" and "Topics covered", for every pool on sale,
 * in three queries (the pools' trees, practice counts by mode, mock papers) and cached like the
 * catalogue: five minutes under the `resources` tag, so an admin change shows
 * at once. Only topic names, flags and counts are kept: no question text,
 * answer or solution is ever read here.
 */

type PracticeGroup = { topic: string | null; year: number | null; extended: boolean; paper: string | null; mode: string; section: string | null; _count: { _all: number } };

/** One row per (topic, year, extended, paper, mode, mastery family): a family is the sub-topic, so ultras fold into it and the cached entry stays small. */
function practiceRows(groups: readonly PracticeGroup[]): TopicSource["practice"] {
  const rows = new Map<string, TopicSource["practice"][number]>();
  for (const g of groups) {
    if (!g.topic) continue;
    const section = g.mode === "mastery" ? (g.section ?? "").split("/")[0] || null : null;
    const key = JSON.stringify([g.topic, g.year, g.extended, g.paper, g.mode, section]);
    const row = rows.get(key);
    if (row) row.count += g._count._all;
    else rows.set(key, { topic: g.topic, year: g.year, extended: g.extended, paper: g.paper, mode: g.mode, section, count: g._count._all });
  }
  return [...rows.values()];
}

async function read(): Promise<Record<string, TopicSource>> {
  const all = await listCatalogue();
  const poolSlugs = [...new Set(all.filter((item) => item.kind === "suite").map(poolOf))];
  if (!poolSlugs.length) return {};
  const pools = await prisma.resProduct.findMany({ where: { kind: "suite", slug: { in: poolSlugs } }, select: { id: true, slug: true, content: true } });
  const ids = pools.map((p) => p.id);
  const [practice, papers] = await Promise.all([
    prisma.resQuestion.groupBy({
      by: ["productId", "topic", "year", "extended", "paper", "mode", "section"],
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
      practice: practiceRows(practice.filter((row) => row.productId === pool.id)),
      mocks: outline.mocks.filter((mock) => withQuestions.has(mock.key)),
    };
  }
  return out;
}

// v3: practice rows carry mode and section, sub-topics their slug (the "at a glance" counts); a new key so no old cached shape is read.
const cached = unstable_cache(read, ["resources-topics-v3"], { revalidate: 300, tags: [RESOURCES_TAG] });

/** "Topics covered" for one sales page; null when there is nothing to show or the database cannot answer. Never throws. */
export async function topicsCoveredFor(item: CatalogueItem, all: readonly CatalogueItem[]): Promise<TopicsCovered> {
  if (item.kind !== "suite" && item.kind !== "bundle" && item.kind !== "pass") return null;
  try {
    return topicsCovered(item, all, await cached());
  } catch {
    return null;
  }
}

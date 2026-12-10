import { prisma } from "@/lib/db";

import { normaliseTargetPath, type AnchorVariants } from "./internal-link-engine";
import type { SeoGeneratorInput } from "./types";

/**
 * The admin's keyword clusters and anchor-text variants, as the page generator
 * reads them.
 *
 * Both tables are empty in production, and empty must mean "generate exactly
 * what was generated before they existed": every consumer treats an empty map
 * as no change. A missing table (an environment the migration has not reached)
 * or any read failure is read as empty too — a page generator that stops
 * working because an optional SEO table is absent is the worse failure.
 *
 * No "server-only": node scripts import the generator. `@/lib/db` keeps it off
 * the client.
 */
export type KeywordVocabulary = {
  anchors: AnchorVariants;
  /** Normalised primary keyword → that cluster's keywords. */
  clusters: ReadonlyMap<string, readonly string[]>;
};

const EMPTY: KeywordVocabulary = { anchors: new Map(), clusters: new Map() };

/** ponytail: a TTL, not tag invalidation — an edit in the console reaches the generator within this window. */
const TTL_MS = 5 * 60 * 1000;

let cached: { at: number; value: Promise<KeywordVocabulary> } | null = null;

export function normaliseKeyword(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase();
}

async function read(): Promise<KeywordVocabulary> {
  let failed = false;
  const tolerate = async <T>(query: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await query();
    } catch (error) {
      failed = true;
      const code = (error as { code?: unknown } | null)?.code;
      // P2021 / P2022: table or column not migrated here. Anything else is worth a line in the log.
      if (code !== "P2021" && code !== "P2022") console.warn("[keyword-vocabulary] read failed; generating without it.", error);
      return [];
    }
  };

  const [variants, clusters] = await Promise.all([
    tolerate(() =>
      prisma.anchorTextVariant.findMany({
        where: { isActive: true, weight: { gt: 0 }, targetPath: { not: null } },
        select: { id: true, anchorText: true, targetPath: true, weight: true },
      }),
    ),
    tolerate(() =>
      prisma.keywordCluster.findMany({
        select: { primaryKeyword: true, keywords: true },
        // First cluster wins on a duplicate primary keyword, by slug, so the choice is stable.
        orderBy: { slug: "asc" },
      }),
    ),
  ]);
  // A failure is not cached: the next generation tries again.
  if (failed) cached = null;

  const anchors = new Map<string, Array<{ id: string; anchorText: string; weight: number }>>();
  for (const variant of variants) {
    if (!variant.targetPath?.trim()) continue;
    const key = normaliseTargetPath(variant.targetPath);
    anchors.set(key, [...(anchors.get(key) ?? []), { id: variant.id, anchorText: variant.anchorText, weight: variant.weight }]);
  }

  const byKeyword = new Map<string, readonly string[]>();
  for (const cluster of clusters) {
    const key = normaliseKeyword(cluster.primaryKeyword);
    if (key && !byKeyword.has(key)) byKeyword.set(key, cluster.keywords);
  }

  return anchors.size === 0 && byKeyword.size === 0 ? EMPTY : { anchors, clusters: byKeyword };
}

export function loadKeywordVocabulary(): Promise<KeywordVocabulary> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  const value = read();
  cached = { at: Date.now(), value };
  return value;
}

/** For tests: forget the cached read. */
export function resetKeywordVocabulary(): void {
  cached = null;
}

/**
 * The generator input with its keyword cluster's keywords added as secondary
 * keywords, after the ones the caller chose. The same object back when no
 * cluster's primary keyword matches, so nothing downstream can differ.
 */
export function withClusterKeywords(
  input: SeoGeneratorInput,
  clusters: KeywordVocabulary["clusters"],
): SeoGeneratorInput {
  const keywords = clusters.get(normaliseKeyword(input.primaryKeyword));
  if (!keywords?.length) return input;

  const seen = new Set([input.primaryKeyword, ...input.secondaryKeywords].map(normaliseKeyword));
  const added = keywords.map((keyword) => keyword.replace(/\s+/g, " ").trim()).filter((keyword) => {
    const key = normaliseKeyword(keyword);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return added.length ? { ...input, secondaryKeywords: [...input.secondaryKeywords, ...added] } : input;
}

/**
 * Lazy shard loader for Dubai head-term pages.
 * Content is sharded the same way as UAE pages — one JSON per shard, loaded on demand.
 * Until content is written by agents, hasContent returns false and the page 404s.
 */

import type { DubaiSeoContent } from "../types";
import slugShardsJson from "./slug-shards.json";

const slugShards = slugShardsJson as Record<string, number>;
const cache = new Map<string, Record<string, DubaiSeoContent>>();

export function hasDubaiContent(slug: string): boolean {
  return slug in slugShards;
}

export async function getDubaiContent(slug: string): Promise<DubaiSeoContent | undefined> {
  const shard = slugShards[slug];
  if (shard === undefined) return undefined;
  const key = String(shard).padStart(3, "0");
  if (!cache.has(key)) {
    try {
      const mod = await import(`./shard-${key}.json`);
      cache.set(key, mod.default as Record<string, DubaiSeoContent>);
    } catch {
      return undefined;
    }
  }
  return cache.get(key)?.[slug];
}

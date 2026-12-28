// Per-page search targets, built from Search Console by scripts/gsc/build-search-targets.mjs.
//   t / d  title and meta description led by the query the page already gets impressions for
//   h      the H1 to match
//   l      [href, label] links to the page that should rank for a search this page competes on
// Server code only: a "use client" file importing this module would ship the whole map to the browser.
import data from "./search-targets.json";
import { normalizePath } from "./canonical";

// l entries are [href, label]; JSON infers string[][], so the type says that rather than a tuple.
export type SearchTarget = { t?: string; d?: string; h?: string; l?: string[][] };
export type SeeAlsoLink = { label: string; href: string };

const TARGETS: Record<string, SearchTarget> = data as Record<string, SearchTarget>;

export function searchTarget(path: string | null | undefined): SearchTarget | undefined {
  return path ? TARGETS[normalizePath(path)] : undefined;
}

export function searchH1(path: string | null | undefined, fallback: string): string {
  return searchTarget(path)?.h ?? fallback;
}

/**
 * The route's own links first, then the page's search-owner links; never the page itself
 * and never the same href twice.
 */
export function seeAlsoLinks(path: string | null | undefined, extra: SeeAlsoLink[] = []): SeeAlsoLink[] {
  const seen = new Set(path ? [normalizePath(path)] : []);
  const out: SeeAlsoLink[] = [];
  for (const link of [...extra, ...(searchTarget(path)?.l ?? []).map(([href, label]) => ({ href, label }))]) {
    const key = normalizePath(link.href);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

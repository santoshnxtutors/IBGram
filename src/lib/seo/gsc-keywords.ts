import type { Metadata } from "next";
import { normalizePath } from "./canonical";
// Built by scripts/gsc/top-queries.mjs: { "/path/": ["query", ...] }, most impressions first.
// Server code only: a "use client" file importing this module would ship the whole map to the browser.
import gscQueries from "./gsc-queries.json";

const QUERIES: Record<string, string[]> = gscQueries;
const MAX_KEYWORDS = 20;

/**
 * Puts the Search Console queries a page really receives at the front of its meta keywords,
 * ahead of the keywords it already had. The page is `path`, else the metadata's canonical.
 * A page with no queries gets its metadata back untouched.
 */
export function withGscKeywords<T extends Metadata>(metadata: T, path?: string): T {
  const canonical = metadata.alternates?.canonical;
  const page = path ?? (canonical && typeof canonical === "object" && "url" in canonical ? canonical.url : canonical);
  const queries = page ? QUERIES[normalizePath(String(page))] : undefined;
  if (!queries?.length) return metadata;

  const existing = metadata.keywords;
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...queries, ...(typeof existing === "string" ? existing.split(",") : (existing ?? []))]) {
    if (typeof raw !== "string") continue; // keyword lists also come from CMS rows
    const keyword = raw.trim();
    if (!keyword || seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    keywords.push(keyword);
    if (keywords.length === MAX_KEYWORDS) break;
  }
  return { ...metadata, keywords };
}

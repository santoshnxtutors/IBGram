import type { Metadata } from "next";
import { normalizePath } from "./canonical";
import { searchTarget } from "./search-targets";
// Built by scripts/gsc/top-queries.mjs: { "/path/": ["query", ...] }, most impressions first.
// Server code only: a "use client" file importing this module would ship the whole map to the browser.
import gscQueries from "./gsc-queries.json";

const QUERIES: Record<string, string[]> = gscQueries;
const MAX_KEYWORDS = 20;

/**
 * Every public page's metadata passes through here, so this is where Search Console data
 * reaches the page: the queries it really receives go to the front of its meta keywords, and
 * a title/description from search-targets.json (written for those same queries) replaces the
 * store's. The page is `path`, else the metadata's canonical. A page with neither gets its
 * metadata back untouched.
 */
export function withGscKeywords<T extends Metadata>(metadata: T, path?: string): T {
  const canonical = metadata.alternates?.canonical;
  const page = path ?? (canonical && typeof canonical === "object" && "url" in canonical ? canonical.url : canonical);
  return withSearchTarget(withQueries(metadata, page ? String(page) : undefined), page ? String(page) : undefined);
}

function withSearchTarget<T extends Metadata>(metadata: T, page: string | undefined): T {
  const target = searchTarget(page);
  if (!target?.t && !target?.d) return metadata;
  const title = target.t ?? null;
  const description = target.d ?? null;
  return {
    ...metadata,
    // absolute: the target is the whole title tag, written to fit; the layout template would add " | IB Gram" again
    ...(title ? { title: { absolute: title } } : {}),
    ...(description ? { description } : {}),
    ...(metadata.openGraph ? { openGraph: { ...metadata.openGraph, ...(title ? { title } : {}), ...(description ? { description } : {}) } } : {}),
    ...(metadata.twitter ? { twitter: { ...metadata.twitter, ...(title ? { title } : {}), ...(description ? { description } : {}) } } : {}),
  };
}

function withQueries<T extends Metadata>(metadata: T, page: string | undefined): T {
  const queries = page ? QUERIES[normalizePath(page)] : undefined;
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

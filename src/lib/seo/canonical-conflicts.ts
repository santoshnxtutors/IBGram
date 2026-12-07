import { normalisePath } from "./orphans";

/**
 * Canonical tags that point somewhere they should not.
 *
 * Pure. Takes what each page claims as its canonical, plus the set of paths
 * that actually answer 200 and the set that redirect, and reports the claims
 * that cost the page its index entry.
 *
 * ## Why each of these is a real defect and not a style note
 *
 * **Shared.** Two pages naming the same canonical is how consolidation works
 * — it is only a defect when the target is a THIRD page neither of them is,
 * or when the pages are not duplicates at all. Both shapes are reported, and
 * the row says which it is, because a flat "N pages share a canonical" count
 * mixes a deliberate fold with a template that hardcoded one URL across
 * hundreds of pages. The second one deletes those pages from the index.
 *
 * **Points at a redirect.** The canonical says "index this URL instead", that
 * URL answers 301, and Google is now being told the authority belongs to a
 * page that does not exist. It resolves this by ignoring the canonical, which
 * means the consolidation silently did nothing.
 *
 * **Points at a 404.** The same, worse: there is no destination at all. The
 * page is asking to be de-indexed in favour of nothing.
 *
 * **Points off-site.** A canonical to another host hands the page away. It is
 * almost always a copied template or a hardcoded staging domain, and it is the
 * single fastest way to remove a page from Google.
 */

export type CanonicalClaim = {
  /** The page carrying the tag. */
  path: string;
  /** What its `<link rel="canonical">` names. Null when it has none. */
  canonical: string | null | undefined;
};

export type CanonicalConflictKind = "off-site" | "to-missing" | "to-redirect" | "shared";

export type CanonicalConflict = {
  kind: CanonicalConflictKind;
  /** The canonical being claimed, as written for `off-site`, normalised otherwise. */
  canonical: string;
  /** The pages making the claim. */
  pages: string[];
  /** The content set(s) involved — the first path segment, as elsewhere. */
  sets: string[];
  detail: string;
};

export type CanonicalConflictReport = {
  /** Worst kind first. Capped — read `total`. */
  conflicts: CanonicalConflict[];
  total: number;
  shown: number;
  capped: boolean;
  byKind: Record<CanonicalConflictKind, number>;
  /** How many claims were examined, and how many pages had no canonical at all. */
  claims: number;
  withoutCanonical: number;
  verdict: string;
};

/** Worst first. A page handed to another host outranks a page sharing a tag. */
const KIND_ORDER: CanonicalConflictKind[] = ["off-site", "to-missing", "to-redirect", "shared"];

function setOf(path: string): string {
  return path.split("/")[1] || "(root)";
}

export function findCanonicalConflicts(input: {
  claims: readonly CanonicalClaim[];
  /** Paths that answer 3xx. A canonical naming one of these is pointing at a redirect. */
  redirectSources?: readonly string[];
  /**
   * Paths known to answer 200 — normally the sitemap.
   *
   * When this is empty the `to-missing` check is SKIPPED rather than run
   * against nothing. Running it would mark every canonical on the site as
   * pointing at a 404, which is a report nobody reads twice.
   */
  known?: readonly string[];
  limit?: number;
}): CanonicalConflictReport {
  const limit = input.limit ?? 100;

  const redirects = new Set<string>();
  for (const entry of input.redirectSources ?? []) {
    const path = normalisePath(entry);
    if (path) redirects.add(path);
  }

  const known = new Set<string>();
  for (const entry of input.known ?? []) {
    const path = normalisePath(entry);
    if (path) known.add(path);
  }
  const canCheckMissing = known.size > 0;

  const conflicts: CanonicalConflict[] = [];
  const sharing = new Map<string, string[]>();
  let withoutCanonical = 0;
  let claims = 0;

  for (const claim of input.claims) {
    const from = normalisePath(claim.path);
    if (!from) continue;
    claims += 1;

    const raw = (claim.canonical ?? "").trim();
    if (!raw) {
      withoutCanonical += 1;
      continue;
    }

    const target = normalisePath(raw);
    if (!target) {
      // normalisePath returns null for any host that is not ours.
      conflicts.push({
        kind: "off-site",
        canonical: raw,
        pages: [from],
        sets: [setOf(from)],
        detail: "The canonical names another host. This page is handing its index entry away.",
      });
      continue;
    }

    const group = sharing.get(target) ?? [];
    group.push(from);
    sharing.set(target, group);

    if (redirects.has(target)) {
      conflicts.push({
        kind: "to-redirect",
        canonical: target,
        pages: [from],
        sets: [setOf(from)],
        detail: "The canonical points at a URL that redirects, so Google ignores it and the consolidation does nothing.",
      });
      continue;
    }

    // Self-canonical is always fine, even when the sitemap has not caught up.
    if (canCheckMissing && target !== from && !known.has(target)) {
      conflicts.push({
        kind: "to-missing",
        canonical: target,
        pages: [from],
        sets: [setOf(from)],
        detail: "The canonical points at a URL that is not in the sitemap, so it is asking to be de-indexed in favour of nothing.",
      });
    }
  }

  for (const [target, pages] of sharing) {
    const unique = [...new Set(pages)].sort();
    if (unique.length < 2) continue;
    const foldsIntoItself = unique.includes(target);
    conflicts.push({
      kind: "shared",
      canonical: target,
      pages: unique,
      sets: [...new Set(unique.map(setOf))].sort(),
      detail: foldsIntoItself
        ? `${unique.length - 1} other page(s) fold into this URL. Deliberate consolidation looks exactly like this — confirm they really are duplicates.`
        : `${unique.length} pages name a canonical that is none of them. If that URL is not their duplicate, every one of these pages is asking to be dropped.`,
    });
  }

  conflicts.sort((a, b) => {
    const rank = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
    if (rank !== 0) return rank;
    return b.pages.length - a.pages.length || a.canonical.localeCompare(b.canonical);
  });

  const byKind: Record<CanonicalConflictKind, number> = {
    "off-site": 0,
    "to-missing": 0,
    "to-redirect": 0,
    shared: 0,
  };
  for (const conflict of conflicts) byKind[conflict.kind] += 1;

  return {
    conflicts: conflicts.slice(0, limit),
    total: conflicts.length,
    shown: Math.min(conflicts.length, limit),
    capped: conflicts.length > limit,
    byKind,
    claims,
    withoutCanonical,
    verdict: verdictFor({ claims, byKind, canCheckMissing }),
  };
}

function verdictFor(input: {
  claims: number;
  byKind: Record<CanonicalConflictKind, number>;
  canCheckMissing: boolean;
}): string {
  if (input.claims === 0) return "No pages were supplied, so no canonical was checked.";

  const parts: string[] = [];
  if (input.byKind["off-site"] > 0) parts.push(`${input.byKind["off-site"]} canonical(s) point at another host`);
  if (input.byKind["to-missing"] > 0) parts.push(`${input.byKind["to-missing"]} point at a URL not in the sitemap`);
  if (input.byKind["to-redirect"] > 0) parts.push(`${input.byKind["to-redirect"]} point at a redirect`);
  if (input.byKind.shared > 0) parts.push(`${input.byKind.shared} URL(s) are claimed by more than one page`);

  const suffix = input.canCheckMissing
    ? ""
    : " No list of live URLs was supplied, so the 404 check was skipped rather than run against nothing.";

  if (parts.length === 0) return `All ${input.claims} canonicals point at a live URL on this site.${suffix}`;
  return `${parts.join("; ")}.${suffix}`;
}

/**
 * Keyword cluster rules, pure.
 *
 * No `server-only`, no Prisma, no React: `page.tsx` reads it, `actions.ts`
 * reads it, `ClusterForms.tsx` is a client component and reads it too. A
 * `"use server"` file may export nothing but async functions and a `page.tsx`
 * may export nothing but the route contract, so the shared vocabulary of a
 * surface has to live in a third module — this one.
 *
 * Everything here is a decision somebody can disagree with, which is why it is
 * testable without a database.
 */

/**
 * What the searcher wants. Borrowed from `GeneratedPage.searchIntent`, which
 * is free text — so this list is the vocabulary the console offers, not a
 * constraint the column enforces, and an unrecognised value renders as itself
 * rather than being hidden.
 */
export const CLUSTER_INTENTS = [
  { value: "informational", label: "Informational", detail: "They are learning. Guides, explainers, syllabus breakdowns." },
  { value: "commercial", label: "Commercial", detail: "They are comparing. Best-of, pricing, tutor comparisons." },
  { value: "transactional", label: "Transactional", detail: "They are ready to book. Hire, book a demo, enquire." },
  { value: "navigational", label: "Navigational", detail: "They are looking for us by name, or for a named school or board." },
  { value: "local", label: "Local", detail: "They added a place. City, sector, society, school." },
] as const;

const INTENT_VALUES = new Set<string>(CLUSTER_INTENTS.map((intent) => intent.value));

export function isClusterIntent(value: string): boolean {
  return INTENT_VALUES.has(value);
}

export function intentLabel(value: string | null | undefined): string {
  if (!value) return "Not set";
  const found = CLUSTER_INTENTS.find((intent) => intent.value === value);
  return found ? found.label : value;
}

/** A cluster may not carry more secondary keywords than this. */
export const MAX_KEYWORDS_PER_CLUSTER = 60;

/**
 * Turn a textarea into a keyword list.
 *
 * Split on newlines AND commas, because both are how somebody pastes a
 * keyword list and guessing which one they meant is a coin toss. Deduped
 * case-insensitively but stored as typed: "IB Math AA" and "ib math aa" are
 * the same target, and keeping both would double-count every page that
 * matches.
 */
export function parseKeywordList(raw: string | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const piece of String(raw ?? "").split(/[\n,]+/)) {
    const value = piece.trim().replace(/\s+/g, " ");
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= MAX_KEYWORDS_PER_CLUSTER) break;
  }

  return out;
}

/**
 * A URL-safe slug, which is also the cluster's natural key.
 *
 * Returns "" for input with nothing slug-shaped in it (punctuation, an emoji,
 * a script this transliterates nothing from) rather than inventing one. The
 * caller refuses an empty slug and says why; a generated fallback like
 * "cluster-7" would be a name nobody can search for later.
 */
export function slugifyCluster(raw: string | null | undefined): string {
  return String(raw ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

export type ClusterTargets = {
  primaryKeyword: string;
  keywords: string[];
};

/**
 * How many generated pages target this cluster.
 *
 * `counts` is keyed by LOWERCASED keyword — one `groupBy` over
 * `GeneratedPage.primaryKeyword` builds it, so this is O(keywords) in memory
 * rather than a query per cluster.
 *
 * Only a page's PRIMARY keyword counts. A page's `secondaryKeywords` would
 * roughly double every figure and make two clusters both claim the same page,
 * so the column says "pages targeting this as their primary" and means it. The
 * surface states that in the header rather than leaving the reader to guess
 * what a number counts.
 */
export function pagesTargeting(cluster: ClusterTargets, counts: ReadonlyMap<string, number>): number {
  let total = 0;
  const seen = new Set<string>();

  for (const keyword of [cluster.primaryKeyword, ...cluster.keywords]) {
    const key = keyword.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    total += counts.get(key) ?? 0;
  }

  return total;
}

/**
 * Two clusters chasing the same keyword.
 *
 * This is the defect the surface exists to surface: two clusters both claiming
 * "IB Math tutor Gurgaon" means two sets of pages competing with each other,
 * which is how a site ends up outranking itself with the weaker page. Compared
 * case-insensitively, and a cluster is never reported as colliding with
 * itself.
 */
export function keywordCollisions(
  clusters: ReadonlyArray<{ id: string; name: string } & ClusterTargets>,
): Map<string, string[]> {
  const owners = new Map<string, Array<{ id: string; name: string }>>();

  for (const cluster of clusters) {
    const seen = new Set<string>();
    for (const keyword of [cluster.primaryKeyword, ...cluster.keywords]) {
      const key = keyword.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const list = owners.get(key) ?? [];
      list.push({ id: cluster.id, name: cluster.name });
      owners.set(key, list);
    }
  }

  const out = new Map<string, string[]>();
  for (const [keyword, holders] of owners) {
    if (holders.length < 2) continue;
    for (const holder of holders) {
      const others = holders.filter((other) => other.id !== holder.id).map((other) => other.name);
      const existing = out.get(holder.id) ?? [];
      // Named by keyword, because "collides with Gurgaon Maths" is not
      // actionable without knowing which word they are fighting over.
      existing.push(`"${keyword}" (also ${others.join(", ")})`);
      out.set(holder.id, existing);
    }
  }
  return out;
}

/** What every action on these two surfaces hands back to the form. */
export type SeoActionResult = { ok: true; message: string } | { ok: false; error: string };

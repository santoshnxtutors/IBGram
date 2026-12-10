/**
 * Pages nothing links to.
 *
 * Pure. Takes the sitemap and the link graph, returns the orphans — no file
 * system, no database, no network, so the rule can be tested instead of
 * trusted.
 *
 * ## Why this is the right diagnosis
 *
 * Search Console reports thousands of URLs as "Discovered – currently not
 * indexed" and the instinct is to look for crawl errors. On this site the
 * sitemap is clean and the server answers 200 — the pages that go unindexed
 * are the pages with **zero inbound internal links**. Google found them in a
 * sitemap, saw nothing else pointing at them, and concluded they were not
 * worth the crawl budget.
 *
 * So "orphan" here means exactly one thing: in the sitemap, and not linked to
 * from anywhere else on the site. That is the actionable number. "How many
 * pages are unindexed" is not — it mixes this cause with four others.
 */

/**
 * The hosts that mean "this site".
 *
 * An absolute link to one of these is an internal link; an absolute link to
 * anything else is not a link to one of our pages at all.
 */
export const SITE_HOSTS: readonly string[] = ["ibgram.com", "www.ibgram.com"];

/** A page's path, normalised so two spellings of the same URL compare equal. */
export function normalisePath(
  href: string | null | undefined,
  siteHosts: readonly string[] = SITE_HOSTS,
): string | null {
  if (!href || typeof href !== "string") return null;

  let path = href.trim();
  if (!path) return null;

  /**
   * Strip the origin ONLY when it is ours.
   *
   * The first version of this matched any absolute URL and took its path, so
   * `https://google.com/` normalised to `/` — an off-site link counted as an
   * inbound link to the home page. The off-site guard below never fired,
   * because by then the scheme had already been stripped off.
   *
   * On a site with a footer linking to half a dozen third parties, that is an
   * orphan report quietly rescuing pages nothing on this site points at.
   */
  const absolute = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(path);
  if (absolute) {
    const host = (absolute[1] ?? "").toLowerCase();
    if (!siteHosts.some((ours) => host === ours.toLowerCase())) return null;
    path = absolute[2] ?? "/";
  }

  // Protocol-relative (`//example.com/x`) is absolute too, and resolves
  // off-site. Caught here because it survives the regex above.
  if (path.startsWith("//")) return null;

  // A mailto:, a tel:, an anchor — none of these is an inbound link to one of
  // our pages.
  if (/^(mailto:|tel:|javascript:|#)/i.test(path)) return null;

  // Drop the query and the fragment: /x?utm=1 and /x#top are the same page,
  // and treating them as different silently inflates the link count.
  path = path.split("#")[0]!.split("?")[0]!;
  if (!path) return null;

  if (!path.startsWith("/")) path = `/${path}`;

  // One trailing-slash spelling. This site's sitemap uses a trailing slash and
  // its links frequently do not, so without this almost every page looks like
  // an orphan — which is the failure mode that makes an orphan report useless
  // rather than merely wrong.
  if (path.length > 1 && !path.endsWith("/")) path = `${path}/`;

  return path.toLowerCase();
}

/** The content set a path belongs to: its first segment, or "(root)" for the home page. */
export function contentSet(path: string): string {
  return path.split("/")[1] || "(root)";
}

export type LinkSource = {
  /** The page the links were found on. */
  from: string;
  /** Every href on it, in any shape. */
  hrefs: readonly (string | null | undefined)[];
};

export type OrphanReport = {
  /** Sitemap paths with no inbound internal link. */
  orphans: string[];
  /** How many sitemap paths were examined. */
  total: number;
  /** Orphans grouped by their first path segment, largest first. */
  bySet: Array<{ set: string; total: number; orphans: number; percent: number }>;
};

/**
 * Which sitemap paths have no inbound internal link?
 *
 * A page linking to ITSELF does not count. Every template emits its own URL
 * somewhere — a canonical tag, a breadcrumb, a language switcher — so counting
 * self-links would report zero orphans on a site made entirely of them.
 */
export function findOrphans(input: {
  sitemap: readonly string[];
  links: readonly LinkSource[];
  /** Paths that are deliberately unlinked and must not be reported. */
  excluded?: readonly string[];
}): OrphanReport {
  const sitemap = new Set<string>();
  for (const entry of input.sitemap) {
    const path = normalisePath(entry);
    if (path) sitemap.add(path);
  }

  const excluded = new Set<string>();
  for (const entry of input.excluded ?? []) {
    const path = normalisePath(entry);
    if (path) excluded.add(path);
  }

  const inbound = new Set<string>();
  for (const source of input.links) {
    const from = normalisePath(source.from);
    for (const href of source.hrefs) {
      const to = normalisePath(href);
      if (!to) continue;
      // Self-links do not rescue a page from being an orphan.
      if (from && to === from) continue;
      inbound.add(to);
    }
  }

  const orphans: string[] = [];
  for (const path of sitemap) {
    if (excluded.has(path)) continue;
    if (inbound.has(path)) continue;
    orphans.push(path);
  }
  orphans.sort();

  /**
   * Grouped by first path segment.
   *
   * A flat list of four thousand orphans is not actionable. "/uae/ is 94%
   * orphaned" is: it says one template stopped emitting its links, and fixing
   * that template fixes every page under it at once.
   */
  const sets = new Map<string, { total: number; orphans: number }>();
  for (const path of sitemap) {
    if (excluded.has(path)) continue;
    const set = contentSet(path);
    const row = sets.get(set) ?? { total: 0, orphans: 0 };
    row.total += 1;
    if (!inbound.has(path)) row.orphans += 1;
    sets.set(set, row);
  }

  const bySet = [...sets.entries()]
    .map(([set, row]) => ({
      set,
      total: row.total,
      orphans: row.orphans,
      percent: row.total > 0 ? Math.round((row.orphans / row.total) * 100) : 0,
    }))
    .sort((a, b) => b.orphans - a.orphans || a.set.localeCompare(b.set));

  return { orphans, total: sitemap.size, bySet };
}

/**
 * Is this orphan report worth acting on?
 *
 * A handful of orphans on a large site is noise. A whole set at 90% is one
 * template that stopped emitting its links, and that is a single fix worth
 * thousands of pages.
 */
export function worstSet(report: OrphanReport, minimumPages = 20): OrphanReport["bySet"][number] | null {
  const candidates = report.bySet.filter((set) => set.total >= minimumPages && set.orphans > 0);
  if (candidates.length === 0) return null;
  // By percentage, not by count: a set of 3,000 with 40 orphans is healthier
  // than a set of 50 with 45, and ranking by count would hide the broken one.
  return [...candidates].sort((a, b) => b.percent - a.percent || b.orphans - a.orphans)[0]!;
}

import { normalisePath, type LinkSource } from "./orphans";

/**
 * The site's internal-link graph, as a cached artefact.
 *
 * Pure: this module validates, normalises and reshapes the artefact. It never
 * touches the file system or the network, so every rule below is testable.
 * Reading the file is the caller's job.
 *
 * ## Why a cached artefact and not a live computation
 *
 * The honest source for "what links to what" is the rendered HTML of every
 * page, and the honest source for "what pages exist" is /sitemap.xml, which is
 * built from the database plus ten code-generated sections and takes minutes
 * to produce cold. The link data itself lives in ~310MB of JSON page stores on
 * disk. None of that can run inside a request: an admin page that spends two
 * minutes parsing a third of a gigabyte is not a page, it is an outage with a
 * spinner.
 *
 * So the graph is built once, out of band, and written to a file.
 *
 * **The trade-off, stated plainly.** Everything on the SEO health board is as
 * old as the artefact. A link added this morning reads as an orphan until the
 * next build; a page deployed this afternoon reads as a deploy gap. That is
 * acceptable ONLY because the board shows the build time next to every number
 * and says so when the artefact is stale or absent — a stale number presented
 * as current is worse than no number, because it gets acted on. If the freshness
 * ever needs to be minutes rather than hours, the fix is to have the deploy
 * write the artefact, not to move the work into the request.
 */

export const LINK_GRAPH_VERSION = 1 as const;

/** How old a nightly artefact may be before the board stops trusting it. */
export const DEFAULT_STALE_AFTER_HOURS = 36;

/** What the crawler found in this page's `application/ld+json` blocks. */
export type PageSchema = {
  /** Every `@type` it declared, deduped. Empty means the page has no JSON-LD. */
  types: string[];
  /** Blocks that did not parse as JSON. Google reads none of these. */
  invalid: number;
  /**
   * Missing required properties, as `"FAQPage: question 3 has no name"`.
   * Rules in `schema-required.mjs`; the crawler applies them to the live HTML.
   */
  issues: string[];
};

export type LinkGraphPage = {
  /** Normalised path, e.g. "/uae/dubai/". */
  path: string;
  title: string | null;
  description: string | null;
  h1: string | null;
  /** What the page claims as its canonical, as written. */
  canonical: string | null;
  /** Internal destinations, normalised and deduped, self-link removed. */
  links: string[];
  schema: PageSchema;
};

export type LinkGraph = {
  version: typeof LINK_GRAPH_VERSION;
  /** ISO timestamp. The board renders this next to every number it derives. */
  builtAt: string;
  /** A sentence naming what produced it, shown under the build time. */
  source: string;
  /** Per-store page counts, so a store that silently stopped contributing shows up. */
  stores: Array<{ name: string; pages: number }>;
  /** Paths this checkout believes it publishes. */
  sitemap: string[];
  /** Paths the live site serves. Empty when the build could not reach it. */
  live: string[];
  pages: LinkGraphPage[];
  /** Total edges, after self-links and duplicates were dropped. */
  edges: number;
  /**
   * False when the artefact was built by a crawler that predates the
   * required-property check. Its pages carry no `issues`, and "no issues"
   * from a check that never ran must not read as a pass.
   */
  schemaChecked: boolean;
};

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed : null;
}

function normaliseList(values: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const path = normalisePath(value);
    if (path) out.add(path);
  }
  return [...out].sort();
}

export type RawPage = {
  path: string;
  title?: string | null;
  description?: string | null;
  h1?: string | null;
  canonical?: string | null;
  links?: readonly (string | null | undefined)[];
  schema?: { types?: readonly unknown[]; invalid?: unknown; issues?: readonly unknown[] } | null;
};

/**
 * Reduce raw page records into the artefact.
 *
 * A page appearing twice — the same URL in two stores — is merged rather than
 * duplicated, with the first record's metadata kept and the links unioned.
 * Two records would double its outbound count and make it look like two pages
 * in every per-set percentage on the board.
 */
export function buildLinkGraph(input: {
  pages: readonly RawPage[];
  sitemap?: readonly string[];
  live?: readonly string[];
  stores?: ReadonlyArray<{ name: string; pages: number }>;
  builtAt?: Date | string;
  source?: string;
}): LinkGraph {
  const merged = new Map<string, LinkGraphPage & { linkSet: Set<string>; typeSet: Set<string>; issueSet: Set<string> }>();

  for (const raw of input.pages) {
    const path = normalisePath(raw.path);
    if (!path) continue;

    let entry = merged.get(path);
    if (!entry) {
      entry = {
        path,
        title: cleanText(raw.title),
        description: cleanText(raw.description),
        h1: cleanText(raw.h1),
        canonical: typeof raw.canonical === "string" && raw.canonical.trim() ? raw.canonical.trim() : null,
        links: [],
        schema: { types: [], invalid: 0, issues: [] },
        linkSet: new Set<string>(),
        typeSet: new Set<string>(),
        issueSet: new Set<string>(),
      };
      merged.set(path, entry);
    }

    for (const type of raw.schema?.types ?? []) {
      if (typeof type === "string" && type.trim()) entry.typeSet.add(type.trim());
    }
    entry.schema.invalid = Math.max(entry.schema.invalid, Number(raw.schema?.invalid) || 0);
    for (const issue of raw.schema?.issues ?? []) {
      if (typeof issue === "string" && issue.trim()) entry.issueSet.add(issue.trim());
    }

    for (const href of raw.links ?? []) {
      const to = normalisePath(href);
      if (!to) continue;
      // A self-link rescues nothing; `findOrphans` drops them too, and dropping
      // them here keeps the stored edge count honest.
      if (to === path) continue;
      entry.linkSet.add(to);
    }
  }

  let edges = 0;
  const pages: LinkGraphPage[] = [];
  for (const entry of merged.values()) {
    const links = [...entry.linkSet].sort();
    edges += links.length;
    pages.push({
      path: entry.path,
      title: entry.title,
      description: entry.description,
      h1: entry.h1,
      canonical: entry.canonical,
      links,
      schema: { types: [...entry.typeSet].sort(), invalid: entry.schema.invalid, issues: [...entry.issueSet] },
    });
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));

  const builtAt =
    input.builtAt instanceof Date
      ? input.builtAt.toISOString()
      : typeof input.builtAt === "string" && !Number.isNaN(Date.parse(input.builtAt))
        ? new Date(input.builtAt).toISOString()
        : new Date().toISOString();

  return {
    version: LINK_GRAPH_VERSION,
    builtAt,
    source: input.source ?? "unknown",
    stores: [...(input.stores ?? [])],
    // Falls back to the pages themselves: a build that could not reach a
    // sitemap still produces a usable orphan report over what it did see,
    // and the board says which list it used.
    sitemap: normaliseList(input.sitemap ?? pages.map((page) => page.path)),
    live: normaliseList(input.live ?? []),
    pages,
    edges,
    schemaChecked: input.pages.some((page) => Array.isArray(page.schema?.issues)),
  };
}

/**
 * Validate an artefact read off disk.
 *
 * Returns null rather than throwing, and rather than trusting: the file is
 * written by a script that can be interrupted mid-write, and a half-written
 * JSON file must render "the artefact is unreadable" on the board, not a 500
 * on an admin page.
 */
export function parseLinkGraph(raw: unknown): LinkGraph | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<LinkGraph>;
  if (candidate.version !== LINK_GRAPH_VERSION) return null;
  if (typeof candidate.builtAt !== "string" || Number.isNaN(Date.parse(candidate.builtAt))) return null;
  if (!Array.isArray(candidate.pages)) return null;

  const pages: RawPage[] = [];
  for (const page of candidate.pages) {
    if (!page || typeof page !== "object") continue;
    const row = page as Partial<LinkGraphPage>;
    if (typeof row.path !== "string") continue;
    pages.push({
      path: row.path,
      title: row.title ?? null,
      description: row.description ?? null,
      h1: row.h1 ?? null,
      canonical: row.canonical ?? null,
      links: Array.isArray(row.links) ? row.links : [],
      schema: row.schema && typeof row.schema === "object" ? row.schema : null,
    });
  }

  const stores = Array.isArray(candidate.stores)
    ? candidate.stores
        .filter((store): store is { name: string; pages: number } =>
          Boolean(store) && typeof store === "object" && typeof (store as { name?: unknown }).name === "string",
        )
        .map((store) => ({ name: store.name, pages: Number(store.pages) || 0 }))
    : [];

  return buildLinkGraph({
    pages,
    sitemap: Array.isArray(candidate.sitemap) ? candidate.sitemap : undefined,
    live: Array.isArray(candidate.live) ? candidate.live : [],
    stores,
    builtAt: candidate.builtAt,
    source: typeof candidate.source === "string" ? candidate.source : "unknown",
  });
}

/** The shape `findOrphans` wants. */
export function toLinkSources(graph: Pick<LinkGraph, "pages">): LinkSource[] {
  return graph.pages.map((page) => ({ from: page.path, hrefs: page.links }));
}

export type GraphAge = {
  builtAt: Date | null;
  ageHours: number | null;
  stale: boolean;
  /** A sentence for the board. Never a bare timestamp with no judgement on it. */
  label: string;
};

/**
 * How old is this artefact, and should the board still be trusted?
 *
 * A future timestamp is treated as stale rather than as zero hours old: it
 * means the clock the artefact was built on disagrees with this one, and an
 * age computed across that disagreement is a number with no meaning.
 */
export function graphAge(
  graph: Pick<LinkGraph, "builtAt">,
  now: Date = new Date(),
  staleAfterHours: number = DEFAULT_STALE_AFTER_HOURS,
): GraphAge {
  const parsed = Date.parse(graph.builtAt);
  if (Number.isNaN(parsed)) {
    return { builtAt: null, ageHours: null, stale: true, label: "Built at an unreadable time — rebuild the artefact." };
  }

  const builtAt = new Date(parsed);
  const ageHours = (now.getTime() - parsed) / 3_600_000;

  if (ageHours < -0.5) {
    return {
      builtAt,
      ageHours,
      stale: true,
      label: `Built ${builtAt.toISOString()}, which is in the future. The build machine's clock disagrees with this one, so its age cannot be read.`,
    };
  }

  const rounded = Math.max(0, Math.round(ageHours));
  const human = rounded < 1 ? "less than an hour ago" : rounded === 1 ? "1 hour ago" : rounded < 48 ? `${rounded} hours ago` : `${Math.round(rounded / 24)} days ago`;

  if (ageHours > staleAfterHours) {
    return {
      builtAt,
      ageHours,
      stale: true,
      label: `Built ${human}. That is past the ${staleAfterHours}-hour freshness window, so every number below may already be wrong — rebuild before acting on it.`,
    };
  }

  return { builtAt, ageHours, stale: false, label: `Built ${human}.` };
}

export type SchemaHealth = {
  pages: number;
  /** Pages with no JSON-LD block at all. */
  without: number;
  /** Pages carrying at least one block that did not parse as JSON. */
  invalid: number;
  /** Which `@type`s the site emits, commonest first. */
  byType: Array<{ type: string; pages: number }>;
  /** Where the missing markup is concentrated. One set means one template. */
  missingBySet: Array<{ set: string; total: number; without: number; percent: number }>;
  verdict: string;
  /** False when the artefact predates the required-property check. */
  propertiesChecked: boolean;
  /** Pages with at least one missing required property, by path. */
  incomplete: Array<{ path: string; issues: string[] }>;
  /** Which type the missing properties belong to, commonest first. One type means one template. */
  incompleteByType: Array<{ type: string; pages: number }>;
};

/**
 * Structured-data coverage, from what the crawl actually found in the HTML.
 *
 * Three failures, kept apart: a page emitting NO markup, a block that does not
 * parse (Google reads neither), and markup that parses but lacks a property
 * Google requires for the rich result (`schema-required.mjs`). The last is
 * only reported for the types that file has a rule for — not a full
 * Schema.org validator, which would bury these under warnings.
 */
export function schemaHealth(graph: Pick<LinkGraph, "pages"> & Partial<Pick<LinkGraph, "schemaChecked">>): SchemaHealth {
  const types = new Map<string, number>();
  const sets = new Map<string, { total: number; without: number }>();
  let without = 0;
  let invalid = 0;
  const incomplete: SchemaHealth["incomplete"] = [];
  const incompleteTypes = new Map<string, number>();

  for (const page of graph.pages) {
    if (page.schema.issues.length > 0) {
      incomplete.push({ path: page.path, issues: page.schema.issues });
      // The rule prefixes each issue with its type ("FAQPage: ..."); a page counts once per type.
      for (const type of new Set(page.schema.issues.map((issue) => issue.split(":")[0]!))) {
        incompleteTypes.set(type, (incompleteTypes.get(type) ?? 0) + 1);
      }
    }
    const set = page.path.split("/")[1] || "(root)";
    const row = sets.get(set) ?? { total: 0, without: 0 };
    row.total += 1;

    if (page.schema.invalid > 0) invalid += 1;
    if (page.schema.types.length === 0) {
      without += 1;
      row.without += 1;
    }
    for (const type of page.schema.types) types.set(type, (types.get(type) ?? 0) + 1);
    sets.set(set, row);
  }

  const byType = [...types.entries()]
    .map(([type, pages]) => ({ type, pages }))
    .sort((a, b) => b.pages - a.pages || a.type.localeCompare(b.type));

  const missingBySet = [...sets.entries()]
    .map(([set, row]) => ({
      set,
      total: row.total,
      without: row.without,
      percent: row.total > 0 ? Math.round((row.without / row.total) * 100) : 0,
    }))
    .filter((row) => row.without > 0)
    .sort((a, b) => b.without - a.without || a.set.localeCompare(b.set));

  return {
    pages: graph.pages.length,
    without,
    invalid,
    byType,
    missingBySet,
    verdict: verdictForSchema({ pages: graph.pages.length, without, invalid, worst: missingBySet[0] }),
    propertiesChecked: graph.schemaChecked ?? true,
    incomplete,
    incompleteByType: [...incompleteTypes.entries()]
      .map(([type, pages]) => ({ type, pages }))
      .sort((a, b) => b.pages - a.pages || a.type.localeCompare(b.type)),
  };
}

function verdictForSchema(input: {
  pages: number;
  without: number;
  invalid: number;
  worst: SchemaHealth["missingBySet"][number] | undefined;
}): string {
  if (input.pages === 0) return "No pages in the artefact, so no markup was checked.";
  if (input.invalid > 0) {
    return `${input.invalid} page(s) carry a JSON-LD block that does not parse. Google reads none of it, so those pages have no structured data at all whatever the template intended.`;
  }
  if (input.without === 0) return `All ${input.pages} crawled pages emit structured data.`;
  const where = input.worst ? ` The worst is /${input.worst.set}/ at ${input.worst.percent}%.` : "";
  return `${input.without} of ${input.pages} pages emit no structured data.${where}`;
}

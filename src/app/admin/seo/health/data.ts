import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "@/lib/db";
import { legacyRedirects } from "@/lib/seo/legacy-redirects";
import { findCanonicalConflicts, type CanonicalConflictReport } from "@/lib/seo/canonical-conflicts";
import { findDeployGap, gapBySet, isSeriousGap, type DeployGap } from "@/lib/seo/deploy-gap";
import { findDuplicates, type DuplicateReport } from "@/lib/seo/duplicates";
import {
  graphAge,
  parseLinkGraph,
  schemaHealth,
  toLinkSources,
  type GraphAge,
  type LinkGraph,
  type SchemaHealth,
} from "@/lib/seo/link-graph";
import { findOrphans, worstSet, type OrphanReport } from "@/lib/seo/orphans";
import { findRedirectChains, type RedirectChainReport, type RedirectRule } from "@/lib/seo/redirect-chains";
import { isUnmigratedSchemaError } from "../../_lib/access";

/**
 * Everything /admin/seo/health renders, assembled once.
 *
 * Two independent sources, deliberately kept independent:
 *
 *   1. **The artefact** — a nightly crawl, on disk. The orphan graph, the
 *      deploy gap, the duplicates, the canonicals and the schema coverage all
 *      come from it, and all of them are exactly as old as it is.
 *   2. **The redirect tables** — the code constant and the database rows. Both
 *      are small and current, so the redirect board renders even when no
 *      artefact has ever been built. A page that shows nothing at all because
 *      one of its six inputs is missing is a page nobody opens twice.
 */

/** Where the nightly build writes the artefact. */
export const ARTEFACT_PATH = process.env.SEO_GRAPH_PATH ?? "var/seo-graph.json";

export const BUILD_COMMAND = "node scripts/seo/build-seo-graph.mjs";

export type ArtefactState = "ok" | "missing" | "unreadable";

export type SeoHealth = {
  artefact: { path: string; state: ArtefactState; detail: string };
  age: GraphAge | null;
  /** What the build compared, in its own words. */
  source: string | null;
  stores: LinkGraph["stores"];
  pagesCrawled: number;
  edges: number;

  orphans: OrphanReport | null;
  worstOrphanSet: ReturnType<typeof worstSet>;

  gap: DeployGap | null;
  gapSerious: boolean;
  gapMissingBySet: ReturnType<typeof gapBySet>;
  gapStaleBySet: ReturnType<typeof gapBySet>;
  /** Set when the crawl recorded no live URLs, so the gap cannot be computed. */
  gapUnavailable: string | null;

  canonical: CanonicalConflictReport | null;
  duplicates: DuplicateReport | null;
  schema: SchemaHealth | null;

  redirects: RedirectChainReport;
  /** Null unless the redirect table could not be read. */
  redirectsError: string | null;
};

async function readArtefact(): Promise<{ graph: LinkGraph | null; state: ArtefactState; detail: string }> {
  const absolute = path.resolve(process.cwd(), ARTEFACT_PATH);
  let raw: string;
  try {
    raw = await readFile(absolute, "utf8");
  } catch {
    return {
      graph: null,
      state: "missing",
      detail: `No artefact at ${ARTEFACT_PATH}. Run \`${BUILD_COMMAND}\` — it crawls the sitemap and writes the file this page reads.`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      graph: null,
      state: "unreadable",
      detail: `${ARTEFACT_PATH} is not valid JSON. A build was probably interrupted mid-write; run \`${BUILD_COMMAND}\` again.`,
    };
  }

  const graph = parseLinkGraph(parsed);
  if (!graph) {
    return {
      graph: null,
      state: "unreadable",
      detail: `${ARTEFACT_PATH} was written by a different version of the builder. Run \`${BUILD_COMMAND}\` to rewrite it.`,
    };
  }
  return { graph, state: "ok", detail: "" };
}

/**
 * The exact-path redirects a crawler can actually walk.
 *
 * `legacyRedirects` is the code table; `RedirectRule` is what the edge proxy
 * applies. The pattern rules declared inline in next.config.ts are NOT here —
 * they cannot be resolved without the request they would match, and
 * `findRedirectChains` reports them as skipped rather than guessing.
 */
async function loadRedirectRules(): Promise<{ rules: RedirectRule[]; error: string | null }> {
  const rules: RedirectRule[] = legacyRedirects.map((rule) => ({
    source: rule.source,
    destination: rule.destination,
    status: 301,
    origin: "code",
  }));

  /**
   * One more than the cap, so a truncated read is detectable.
   *
   * A chain checker fed a silently truncated rule table reports "everything
   * lands in one hop" while the rule that closed a loop sits outside the
   * window. The cap has to be visible, like every other cap on this page.
   */
  const CAP = 5000;

  try {
    const rows = await prisma.redirectRule.findMany({
      where: { isActive: true },
      select: { sourcePath: true, targetPath: true, statusCode: true },
      orderBy: { sourcePath: "asc" },
      take: CAP + 1,
    });
    for (const row of rows.slice(0, CAP)) {
      rules.push({
        source: row.sourcePath,
        destination: row.targetPath,
        status: row.statusCode,
        origin: "database",
      });
    }
    return {
      rules,
      error:
        rows.length > CAP
          ? `More than ${CAP.toLocaleString()} active redirect rules exist; only the first ${CAP.toLocaleString()} were walked, so a chain or loop may be hidden outside that window.`
          : null,
    };
  } catch (error) {
    // By code, never by message text: only the pre-migration window is allowed
    // to degrade this to "the code table only".
    if (isUnmigratedSchemaError(error)) {
      return { rules, error: "The redirect-rule migration has not run on this database, so only the redirects declared in code were walked." };
    }
    return { rules, error: "The redirect-rule table could not be read, so only the redirects declared in code were walked." };
  }
}

export async function loadSeoHealth(): Promise<SeoHealth> {
  const [{ graph, state, detail }, { rules, error: redirectsError }] = await Promise.all([
    readArtefact(),
    loadRedirectRules(),
  ]);

  const redirects = findRedirectChains({ rules });
  const base = {
    artefact: { path: ARTEFACT_PATH, state, detail },
    redirects,
    redirectsError,
  };

  if (!graph) {
    return {
      ...base,
      age: null,
      source: null,
      stores: [],
      pagesCrawled: 0,
      edges: 0,
      orphans: null,
      worstOrphanSet: null,
      gap: null,
      gapSerious: false,
      gapMissingBySet: [],
      gapStaleBySet: [],
      gapUnavailable: null,
      canonical: null,
      duplicates: null,
      schema: null,
    };
  }

  const orphans = findOrphans({ sitemap: graph.sitemap, links: toLinkSources(graph) });

  /**
   * With no live URLs recorded, `findDeployGap` would report every page on the
   * site as missing — a 0% agreement banner caused entirely by the build not
   * reaching the server. Refused rather than rendered.
   */
  const gapUnavailable =
    graph.live.length === 0
      ? "The build recorded no live URLs, so the deploy gap cannot be computed. Re-run the builder against a site it can actually reach."
      : null;

  /**
   * No display cap, deliberately.
   *
   * The board never renders the raw path lists — it renders `gapBySet` counts
   * built FROM them. With the module's default limit of 100 those counts would
   * be a grouping of the first hundred paths presented as the whole gap, which
   * is precisely the "truncated table that reads as complete" this console has
   * shipped before. The lists are grouped and discarded, so the only cost of
   * lifting the cap is holding them for the length of one render.
   */
  const gap = gapUnavailable
    ? null
    : findDeployGap({ expected: graph.sitemap, live: graph.live, limit: Number.MAX_SAFE_INTEGER });

  const redirectSources = rules.map((rule) => rule.source);

  return {
    ...base,
    age: graphAge(graph),
    source: graph.source,
    stores: graph.stores,
    pagesCrawled: graph.pages.length,
    edges: graph.edges,

    orphans,
    worstOrphanSet: worstSet(orphans),

    gap,
    gapSerious: gap ? isSeriousGap(gap) : false,
    gapMissingBySet: gap ? gapBySet(gap.missing) : [],
    gapStaleBySet: gap ? gapBySet(gap.stale) : [],
    gapUnavailable,

    canonical: findCanonicalConflicts({
      claims: graph.pages.map((page) => ({ path: page.path, canonical: page.canonical })),
      redirectSources,
      known: graph.live.length > 0 ? graph.live : graph.sitemap,
    }),
    duplicates: findDuplicates({ pages: graph.pages }),
    schema: schemaHealth(graph),
  };
}

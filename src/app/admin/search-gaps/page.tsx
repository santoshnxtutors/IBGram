import { prisma } from "@/lib/db";
import { groupSearches, summariseGaps, type SearchGap, type SearchRow } from "@/lib/search/gaps";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { Timestamp } from "../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Search gaps | IB Gram Admin" };

/**
 * What people searched for and we could not serve.
 *
 * This ranked list is the SEO backlog, so its order is the product. Terms we
 * have NEVER served come first — those are pages that do not exist — then
 * terms that sometimes return nothing, then the served ones for context. Within
 * each tier, volume: a question asked forty times outranks one asked twice.
 *
 * The ranking and the grouping key both live in `@/lib/search/gaps`, which is
 * pure and tested. This page only queries, draws, and says what window it is
 * looking at — a backlog that silently reflects a slice of the data would have
 * somebody writing pages for the wrong terms.
 */

/**
 * The newest searches this page groups in one pass.
 *
 * §9's budget calls for cursor pagination above 5,000 rows, and grouping has to
 * see every row it counts, so the window is bounded here and declared on the
 * page rather than quietly truncated. Grouping is deliberately NOT pushed into
 * a `groupBy`: the facets, the "ever served" maximum and the ranking tiers all
 * come out of the same pass, and splitting them across SQL and TypeScript is
 * how the two definitions of the key drift apart.
 */
const WINDOW_ROWS = 5000;

const COLUMNS: Array<LedgerColumn<SearchGap>> = [
  { key: "term", header: "Searched for", width: "20rem", primary: true, cell: (row) => row.normalised },
  { key: "searches", header: "Searches", width: "8rem", align: "right", cell: (row) => row.searches },
  {
    key: "zeroResults",
    header: "Found nothing",
    width: "10rem",
    align: "right",
    cell: (row) => row.zeroResults,
  },
  {
    key: "bestResultCount",
    header: "Best match count",
    width: "11rem",
    align: "right",
    cell: (row) => row.bestResultCount,
  },
  {
    key: "facets",
    header: "City / curriculum",
    width: "14rem",
    hideOnMobile: true,
    cell: (row) => facetLabel(row),
  },
  { key: "lastSeen", header: "Last seen", width: "11rem", cell: (row) => <Timestamp value={row.lastSeen} /> },
];

/** The facets recorded with the search, or an em dash when there were none. */
function facetLabel(row: SearchGap): string {
  const parts = [...row.cities.slice(0, 2), ...row.curricula.slice(0, 2)];
  const hidden = row.cities.length + row.curricula.length - parts.length;
  if (parts.length === 0) return "—";
  return hidden > 0 ? `${parts.join(", ")} +${hidden}` : parts.join(", ");
}

export default async function SearchGapsPage() {
  await requireCapability("seo.manage");

  let gaps: SearchGap[] = [];
  let rowsRead = 0;
  let oldestInWindow: Date | null = null;
  let loadError: string | null = null;

  try {
    const rows: SearchRow[] = await prisma.searchLog.findMany({
      orderBy: { createdAt: "desc" },
      take: WINDOW_ROWS,
      select: {
        term: true,
        normalised: true,
        resultCount: true,
        city: true,
        curriculum: true,
        createdAt: true,
      },
    });

    rowsRead = rows.length;
    // The rows arrive newest first, so the last one bounds the window. Shown on
    // the page: "forty searches found nothing" means nothing without a period.
    oldestInWindow = rows.length > 0 ? (rows[rows.length - 1]?.createdAt ?? null) : null;
    gaps = groupSearches(rows);
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The search log table is not available on this environment yet. Apply the Phase 4 migration."
      : error instanceof Error
        ? error.message
        : "Could not read the search log.";
  }

  const summary = summariseGaps(gaps);
  const windowFull = rowsRead === WINDOW_ROWS;

  return (
    <AdminShell>
      <AdminPageHeader
        // "Growth", not "Demand": the phase that built it is Demand, but it is
        // gated on seo.manage and it sits with SEO in the rail, so the eyebrow
        // names the group a reader will find it under.
        eyebrow="Growth"
        title="Search gaps"
        description="What people searched for on the dashboard and what we had to show them. Terms we have never served are at the top: each one is a page that should exist."
      />

      {/* Not drawn when the read failed: four zeroes over "unavailable" reads
          as "nobody searched", which is the one thing this page must never
          say by accident. */}
      {!loadError && (
        <MetricRail
          metrics={[
            { label: "Searches", value: summary.searches },
            { label: "Distinct terms", value: summary.terms },
            { label: "Never served", value: summary.unmetTerms },
            { label: "Found nothing", value: summary.unmetSearches },
          ]}
        />
      )}

      {loadError ? (
        <AdminEmptyState title="Search gaps unavailable" detail={loadError} />
      ) : (
        <Section label="The backlog">
          {windowFull && (
            <Panel>
              {/* Said out loud, because a truncated backlog read as a complete
                  one is how a term with real volume gets written off. */}
              <p style={{ color: "var(--ac-warn)", fontWeight: 600 }}>
                This is the most recent {WINDOW_ROWS.toLocaleString("en-IN")} searches only
                {oldestInWindow ? `, back to ${oldestInWindow.toISOString().slice(0, 10)}` : ""}. Older
                searches are not counted in the numbers above.
              </p>
            </Panel>
          )}

          <Ledger
            caption="Searches grouped by term, never-served first"
            columns={COLUMNS}
            rows={gaps}
            getRowKey={(row) => row.normalised}
            // The spine carries the only judgement on the page: a term we have
            // never served is attention, and one asked repeatedly and never
            // served is danger — it is losing us enquiries today, not someday.
            getRowState={(row) => (row.unmet ? (row.searches >= 3 ? "danger" : "attention") : "idle")}
            empty={{
              title: "No searches recorded yet",
              detail:
                "Searches are logged from the student tutor finder. Nothing before that page shipped was recorded, so an empty table here means no searches since, not no demand.",
            }}
          />
        </Section>
      )}
    </AdminShell>
  );
}

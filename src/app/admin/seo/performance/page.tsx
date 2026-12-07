import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadPerformance, parseDimension, PERFORMANCE_DIMENSIONS } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { RANGE_PRESETS, parseRangeDays } from "@/lib/gsc/ranges";

import { CapNote, Change, Freshness, GscNotice, GscTabs, SwitchRow, num, pct, pos } from "./gsc-ui";

/**
 * Search performance: clicks, impressions, CTR and position by page, query,
 * country or device, against the equivalent window before it.
 *
 * This is `scripts/gsc/queries.mjs` and `scripts/gsc/page-queries.mjs` with
 * the console.log removed. The one deliberate difference is the comparison:
 * the scripts printed a single window, so "CTR fell" was a claim nobody could
 * check. Every row here carries what it was doing in the previous period.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Search performance — IBGram admin" };

export default async function GscPerformancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const query = await searchParams;
  const days = parseRangeDays(query.range);
  const dimension = parseDimension(query.dim);
  const board = await loadPerformance(days, dimension);

  const href = (next: { range?: number; dim?: string }) =>
    `/admin/seo/performance?range=${next.range ?? days}&dim=${next.dim ?? dimension}`;

  const columns: Array<LedgerColumn<(typeof board.rows)[number]>> = [
    {
      key: "label",
      header: dimension === "page" ? "Page" : dimension === "query" ? "Query" : "Name",
      width: "22rem",
      primary: true,
      cell: (row) => <span className="break-words">{row.label}</span>,
    },
    { key: "clicks", header: "Clicks", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{num(row.clicks)}</span> },
    { key: "clicksDelta", header: "Δ clicks", width: "6rem", align: "right", cell: (row) => <Change value={row.clicksDelta} /> },
    { key: "impressions", header: "Impressions", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{num(row.impressions)}</span> },
    { key: "impressionsDelta", header: "Δ impr", width: "6rem", align: "right", hideOnMobile: true, cell: (row) => <Change value={row.impressionsDelta} /> },
    { key: "ctr", header: "CTR", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{pct(row.ctr)}</span> },
    { key: "position", header: "Position", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{pos(row.position)}</span> },
    {
      key: "positionDelta",
      header: "Δ pos",
      width: "5.5rem",
      align: "right",
      // Positive means it moved UP the page, so positive is good news here
      // even though the underlying number got smaller.
      cell: (row) => <Change value={row.positionDelta} />,
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Search performance"
        description={`${board.rangeLabel}, compared with the ${days} days before it. Search Console settles its data about three days late, so today and yesterday are deliberately not in this window.`}
      />
      <GscTabs current="/admin/seo/performance" />

      <SwitchRow
        label="Window"
        options={RANGE_PRESETS.map((preset) => ({
          href: href({ range: preset }),
          label: `${preset} days`,
          active: preset === days,
        }))}
      />
      <SwitchRow
        label="Break down by"
        options={PERFORMANCE_DIMENSIONS.map((option) => ({
          href: href({ dim: option }),
          label: option.charAt(0).toUpperCase() + option.slice(1),
          active: option === dimension,
        }))}
      />

      {board.failure && <GscNotice failure={board.failure} what="Search performance" />}
      {board.comparisonFailure && (
        <GscNotice
          failure={{
            reason: board.comparisonFailure.reason,
            message: `${board.comparisonFailure.message} Every change column below therefore reads as if the previous period were empty — ignore the deltas until this clears.`,
          }}
          what="The comparison period"
        />
      )}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} />

          <MetricRail
            metrics={[
              { label: "Clicks", value: num(board.totals.clicks), delta: board.totals.clicks - board.previousTotals.clicks },
              {
                label: "Impressions",
                value: num(board.totals.impressions),
                delta: board.totals.impressions - board.previousTotals.impressions,
              },
              { label: "CTR", value: pct(board.totals.ctr) },
              {
                label: "Average position",
                value: pos(board.totals.position),
                // Lower is better, so the arrow has to be inverted or the
                // rail cheers an improvement as a fall.
                delta: board.previousTotals.position
                  ? Number((board.totals.position - board.previousTotals.position).toFixed(1))
                  : undefined,
                invertDelta: true,
              },
            ]}
          />

          {board.brand && (
            <p className="mb-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              Brand queries took {num(board.brand.brand.clicks)} clicks at {pct(board.brand.brand.ctr)};
              everything else took {num(board.brand.nonBrand.clicks)} at {pct(board.brand.nonBrand.ctr)}.
              The non-brand figure is the one that measures the site.
            </p>
          )}

          <CapNote shown={board.rows.length} total={board.totalRows} what={`${dimension} rows`} atCeiling={board.atCeiling} />
        </>
      )}

      {/* No table at all when the call failed. The notice above already says
          what went wrong and why; a LedgerError under it repeats the same
          sentence in a second box. */}
      {!board.failure && (
      <Ledger
        caption={`Search performance by ${dimension}`}
        columns={columns}
        rows={board.rows}
        getRowKey={(row) => row.key}
        empty={{
          title: "No rows in this window",
          detail:
            "Search Console answered, and returned nothing for this breakdown. A 7-day window on a quiet dimension can genuinely be empty — try 90 days before concluding anything.",
        }}
      />
      )}
    </AdminShell>
  );
}

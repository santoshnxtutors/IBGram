import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadPerformance, parseDimension, parsePageFilter, PERFORMANCE_DIMENSIONS } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { parseRangeSelection } from "@/lib/gsc/ranges";

import { CapNote, Change, Freshness, GscNotice, GscTabs, RangeControl, SwitchRow, num, pct, pos } from "./gsc-ui";

/**
 * Search performance: clicks, impressions, CTR and position by page, query,
 * country, device or day, against the equivalent window before it. A page
 * row opens that page's own queries (`?page=`), and the page breakdown
 * carries the www-versus-bare split.
 *
 * This is `scripts/gsc/queries.mjs`, `page-queries.mjs`, `daily.mjs` and
 * `www-split.mjs` with the console.log removed. The one deliberate difference is the comparison:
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
  const selection = parseRangeSelection(query);
  const dimension = parseDimension(query.dim);
  const pageFilter = parsePageFilter(query.page);
  const board = await loadPerformance(selection, dimension, pageFilter);

  // `page: null` clears the filter; leaving it out keeps the current one. The
  // window (preset or custom dates, and the comparison) rides along on every
  // link. The trailing slash is the canonical form (`trailingSlash: true`), so
  // a click is not a redirect hop.
  const href = (next: { dim?: string; page?: string | null }) => {
    const target = next.page === undefined ? pageFilter : next.page;
    const params = new URLSearchParams({ ...selection.params, dim: next.dim ?? dimension });
    if (target) params.set("page", target);
    return `/admin/seo/performance/?${params}`;
  };

  const columns: Array<LedgerColumn<(typeof board.rows)[number]>> = [
    {
      key: "label",
      header: dimension === "page" ? "Page" : dimension === "query" ? "Query" : dimension === "date" ? "Day" : "Name",
      width: "22rem",
      primary: true,
      cell: (row) =>
        dimension === "date" ? (
          <time dateTime={row.key}>{row.label}</time>
        ) : (
          <span className="break-words">{row.label}</span>
        ),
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
        description={`${board.rangeLabel}, compared with ${board.comparisonLabel}. Search Console settles its data about three days late, so the last three days are never in a window.`}
      />
      <GscTabs current="/admin/seo/performance" />

      <RangeControl action="/admin/seo/performance/" selection={selection} keep={{ dim: dimension, page: pageFilter }} />
      <SwitchRow
        label="Break down by"
        options={PERFORMANCE_DIMENSIONS.map((option) => ({
          href: href({ dim: option }),
          label: option.charAt(0).toUpperCase() + option.slice(1),
          active: option === dimension,
        }))}
      />

      {pageFilter && (
        <p className="mb-4 text-[length:var(--ac-text-sm)] break-words" style={{ color: "var(--ac-ink-2)" }}>
          Only <strong style={{ color: "var(--ac-ink)" }}>{pageFilter}</strong> — the exact URL, host included.{" "}
          <Link href={href({ dim: "page", page: null })} className="underline">
            Back to every page
          </Link>
        </p>
      )}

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

          {board.hosts && board.hosts.length > 0 && (
            <p className="mb-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              By host:{" "}
              {board.hosts
                .map(
                  (share) =>
                    `${share.host} took ${num(share.totals.impressions)} impressions on ${num(share.pages)} URLs at position ${pos(share.totals.position)} (${num(share.previous.impressions)} in the comparison window)`,
                )
                .join("; ")}
              . Open a page to see the queries it is shown for.
            </p>
          )}

          {dimension === "date" && (
            <p className="mb-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              Each day&apos;s change is against{" "}
              {board.comparison === "year" ? "the same date a year earlier" : "the same day one window earlier"}.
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
        caption={`Search performance by ${dimension}${pageFilter ? ` for ${pageFilter}` : ""}`}
        columns={columns}
        rows={board.rows}
        getRowKey={(row) => row.key}
        getRowHref={dimension === "page" && !pageFilter ? (row) => href({ dim: "query", page: row.key }) : undefined}
        empty={{
          title: "No rows in this window",
          detail: pageFilter
            ? "Search Console answered, and has nothing for this URL in this window. www. and bare are separate URLs on this property — check the host before concluding anything."
            : "Search Console answered, and returned nothing for this breakdown. A 7-day window on a quiet dimension can genuinely be empty — try 90 days before concluding anything.",
        }}
      />
      )}
    </AdminShell>
  );
}

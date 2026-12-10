import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadProblemPages, type ProblemRow } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { clampPage, parsePage, parseSort } from "../../_ui/ledger-state";
import { MetricRail } from "../../_ui/page-shell";
import { PROBLEM_MIN_IMPRESSIONS, PROBLEM_MIN_POSITION, type Segment } from "@/lib/gsc/problem-pages";
import { parseRangeSelection } from "@/lib/gsc/ranges";

import { CapNote, Freshness, GscNotice, GscTabs, RangeControl, num, pct, pos } from "../performance/gsc-ui";

/**
 * Problem pages: everything ranked 20 or lower with real impressions, what
 * Google shows each one for, whether that query is one the page can win, and
 * the file that holds its content.
 *
 * `scripts/gsc/problem-pages.mjs`, `page-intent.mjs` and `map-all-targets.mjs`
 * without the console.log, plus `daily.mjs`'s segment table — the impression
 * mix by content set, which /admin/seo/performance does not show.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Problem pages — IBGram admin" };

const BASE = "/admin/seo/problem-pages/";
const SORTABLE = ["impressions", "clicks", "position"] as const;

function sortRows(rows: ProblemRow[], key: string | null, direction: "asc" | "desc"): ProblemRow[] {
  if (!key) return rows; // the loader's order: impressions, biggest first
  const field = key as (typeof SORTABLE)[number];
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => sign * (a[field] - b[field]));
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

const small = "mt-0.5 text-[length:var(--ac-text-xs)] break-words";

export default async function GscProblemPagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const query = await searchParams;
  // 90 days by default, as the script ran: a 7-day window has too few
  // impressions per page for "ranked 20+" to mean much.
  const selection = parseRangeSelection(query, { fallbackDays: 90 });
  const board = await loadProblemPages(selection);

  const sort = parseSort(query, SORTABLE);
  const sorted = sortRows(board.rows, sort.key, sort.direction);
  const pageState = clampPage(parsePage(query), sorted.length);
  const shown = sorted.slice((pageState.page - 1) * pageState.pageSize, pageState.page * pageState.pageSize);
  const reAnchor = board.rows.filter((row) => row.intent.mode === "re-anchor").length;

  const columns: Array<LedgerColumn<ProblemRow>> = [
    {
      key: "path",
      header: "Page",
      width: "22rem",
      primary: true,
      cell: (row) => {
        const host = new URL(row.url).hostname;
        return (
          <div className="min-w-0">
            <span className="break-words font-medium">{row.path}</span>
            {!host.startsWith("www.") && (
              <span className="ml-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
                on {host}
              </span>
            )}
            <p className={small} style={{ color: "var(--ac-ink-3)" }}>
              {row.queries.length
                ? row.queries.map((q) => `${q.query} (${num(q.impressions)} impr, pos ${q.position.toFixed(0)})`).join(" · ")
                : "Google anonymised every query for this page."}
            </p>
          </div>
        );
      },
    },
    { key: "impressions", header: "Impressions", width: "7rem", align: "right", sortable: true, cell: (row) => <span className="ac-num">{num(row.impressions)}</span> },
    { key: "clicks", header: "Clicks", width: "5rem", align: "right", sortable: true, cell: (row) => <span className="ac-num">{num(row.clicks)}</span> },
    { key: "position", header: "Position", width: "5.5rem", align: "right", sortable: true, cell: (row) => <span className="ac-num">{pos(row.position)}</span> },
    {
      key: "intent",
      header: "What to do",
      width: "16rem",
      cell: (row) => (
        <div className="min-w-0">
          <span
            className="font-semibold"
            style={{ color: row.intent.mode === "re-anchor" ? "var(--ac-warn)" : "var(--ac-navy-700)" }}
          >
            {row.intent.mode === "re-anchor" ? "Re-anchor" : "Strengthen"}
          </span>
          <p className={small} style={{ color: "var(--ac-ink-2)" }}>
            Target: {row.intent.targetQuery}
          </p>
        </div>
      ),
    },
    {
      key: "owner",
      header: "Content",
      width: "16rem",
      cell: (row) => (
        <div className="min-w-0">
          <span>{row.owner.contentSet}</span>
          {row.owner.file && (
            <p className={`${small} font-mono`} style={{ color: "var(--ac-ink-3)" }}>
              {row.owner.file}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "open",
      header: "Open",
      width: "8rem",
      cell: (row) => (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--ac-text-xs)] font-semibold">
          <Link href={`/admin/seo/inspect/?url=${encodeURIComponent(row.url)}`} className="underline" style={{ color: "var(--ac-navy-500)" }}>
            Inspect
          </Link>
          <Link
            href={`/admin/seo/performance/?${new URLSearchParams({ ...selection.params, dim: "query", page: row.url })}`}
            className="underline"
            style={{ color: "var(--ac-navy-500)" }}
          >
            Queries
          </Link>
          {row.owner.editorHref && (
            <Link href={row.owner.editorHref} className="underline" style={{ color: "var(--ac-navy-500)" }}>
              Edit
            </Link>
          )}
        </div>
      ),
    },
  ];

  const segmentColumns: Array<LedgerColumn<Segment>> = [
    { key: "name", header: "Content set", width: "14rem", primary: true, cell: (row) => row.name },
    { key: "pages", header: "Pages", width: "5rem", align: "right", cell: (row) => <span className="ac-num">{num(row.pages)}</span> },
    { key: "impressions", header: "Impressions", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{num(row.impressions)}</span> },
    { key: "share", header: "Share", width: "5rem", align: "right", cell: (row) => <span className="ac-num">{pct(row.share)}</span> },
    { key: "ctr", header: "CTR", width: "5rem", align: "right", hideOnMobile: true, cell: (row) => <span className="ac-num">{pct(row.ctr)}</span> },
    { key: "position", header: "Position", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{pos(row.position)}</span> },
    { key: "problemPages", header: "Ranked 20+", width: "6rem", align: "right", cell: (row) => <span className="ac-num">{num(row.problemPages)}</span> },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Problem pages"
        description={`${board.rangeLabel}. Pages at average position ${PROBLEM_MIN_POSITION} or lower with at least ${PROBLEM_MIN_IMPRESSIONS} impressions. A page that low is usually matched to a query it cannot win, so the fix is targeting, not more words: "Strengthen" means the top query is on the page's own topic; "Re-anchor" means aim it back at the query its URL deserves.`}
      />
      <GscTabs current="/admin/seo/problem-pages" />

      <RangeControl action={BASE} selection={selection} keep={{ sort: one(query.sort), per: one(query.per) }} withComparison={false} />

      {board.failure && <GscNotice failure={board.failure} what="Problem pages" />}
      {board.queryFailure && (
        <GscNotice
          failure={{
            reason: board.queryFailure.reason,
            message: `${board.queryFailure.message} The pages and their figures below are still right; what is missing is the queries under each one, so every page reads as "Re-anchor".`,
          }}
          what="The per-query breakdown"
        />
      )}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} />
          <MetricRail
            metrics={[
              { label: "Pages ranked 20+", value: num(board.summary.pages) },
              { label: "Their impressions", value: `${num(board.summary.problemImpressions)} (${pct(board.summary.problemShare)})` },
              { label: "Need re-anchoring", value: num(reAnchor) },
              { label: "Site average position", value: pos(board.summary.sitePosition) },
              { label: "If these reached 12", value: pos(board.summary.ifMovedTo12) },
              { label: "If these reached 8", value: pos(board.summary.ifMovedTo8) },
            ]}
          />
          {board.ownerFailure && (
            <p className="mb-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
              {board.ownerFailure}
            </p>
          )}
          {board.queriesAtCeiling && (
            <p className="mb-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
              Search Console had more page-and-query rows than this board reads, so some pages list fewer queries than
              they have. A shorter window gives the full list.
            </p>
          )}
          <CapNote shown={board.rows.length} total={board.rows.length} what="pages" atCeiling={board.atCeiling} />
        </>
      )}

      {!board.failure && (
        <Ledger
          caption="Pages ranked 20 or lower, with the queries they rank for"
          columns={columns}
          rows={shown}
          getRowKey={(row) => row.url}
          basePath={BASE}
          query={query}
          sort={sort}
          total={sorted.length}
          pageState={pageState}
          empty={{
            title: "No page is ranked 20 or lower in this window",
            detail: `Search Console answered, and no page has ${PROBLEM_MIN_IMPRESSIONS}+ impressions at position ${PROBLEM_MIN_POSITION} or lower. On a short window that is usually too little data rather than good news — try 90 days.`,
          }}
        />
      )}

      {!board.failure && board.segments.length > 0 && (
        <section className="mt-8">
          <h2 className="ac-section mb-1">Impressions by content set</h2>
          <p className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Every page with impressions in this window, grouped by the content set that owns it, with its
            impression-weighted position. A set with a large share and a low position is what drags the site
            average down; the last column says how many of its pages are on the list above.
          </p>
          <Ledger
            caption="Impressions by content set"
            columns={segmentColumns}
            rows={board.segments}
            getRowKey={(row) => row.name}
          />
        </section>
      )}
    </AdminShell>
  );
}

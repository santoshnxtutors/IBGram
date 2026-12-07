import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { type Ga4Range, loadGa4Board } from "../_lib/ga4-admin";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";

import {
  CapNote,
  Change,
  Freshness,
  GscEmpty,
  GscNotice,
  SwitchRow,
  num,
  pct,
} from "../seo/performance/gsc-ui";

/**
 * Analytics: GA4's own numbers, and the join with Search Console.
 *
 * Phase 9 asked for "GA4 in-panel — sessions, source/medium, landing pages,
 * conversions, correlated with GSC on one screen". The first three are a
 * weaker view of what Google's own UI already shows; the fourth is the reason
 * this page exists.
 *
 * ## The table at the bottom is the product
 *
 * One row per landing page, with Search Console's impressions and clicks
 * beside GA4's sessions and conversions, and a verdict derived from the four:
 *
 *   **Tracking gap** — clicks arrived, no session was recorded. An engineering
 *   fault (redirect, missing tag, consent), not a content one. With 9,556 SEO
 *   pages this is the category that silently loses attribution, and it was
 *   previously invisible without exporting both tools to a spreadsheet.
 *
 *   **Page problem** — sessions arrive, nobody converts. The page ranks and
 *   reads badly.
 *
 *   **Worth more impressions** — it converts but barely gets clicked. Where
 *   effort pays back.
 *
 * ## Why no realtime panel
 *
 * The Data API bills tokens per property per hour and the figures are cached
 * for thirty minutes (`src/lib/ga4/client.ts`). A live counter would spend the
 * quota this board needs on a number nobody acts on.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Analytics — IBGram admin" };

const RANGES: Ga4Range[] = [7, 28, 90];

const VERDICT: Record<string, { label: string; tone: string; title: string }> = {
  "tracking-gap": {
    label: "Tracking gap",
    tone: "var(--ac-danger)",
    title:
      "Search Console recorded clicks to this page and GA4 recorded no sessions. Check for a redirect, a missing tag or a consent block before reading anything else here.",
  },
  "page-problem": {
    label: "Page problem",
    tone: "var(--ac-warn)",
    title: "People arrive and nobody converts. The traffic is real; the page is not doing its job.",
  },
  "buy-more": {
    label: "Worth more impressions",
    tone: "var(--ac-ok)",
    title: "It converts but is barely clicked. More visibility here pays back.",
  },
  healthy: { label: "—", tone: "var(--ac-ink-3)", title: "Nothing stands out about this row." },
  unknown: {
    label: "No search data",
    tone: "var(--ac-ink-3)",
    title: "Search Console did not return a row for this path, so no verdict can be drawn.",
  },
};

export default async function AdminAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Same capability as the SEO boards: this is the same data, joined.
  await requireCapability("seo.manage");

  const query = await searchParams;
  const raw = Number(Array.isArray(query.range) ? query.range[0] : query.range);
  const days: Ga4Range = RANGES.includes(raw as Ga4Range) ? (raw as Ga4Range) : 28;

  const board = await loadGa4Board(days);

  const channelColumns: Array<LedgerColumn<(typeof board.channels)[number]>> = [
    { key: "source", header: "Source", width: "12rem", primary: true, cell: (row) => row.source },
    { key: "medium", header: "Medium", width: "9rem", cell: (row) => row.medium },
    {
      key: "sessions",
      header: "Sessions",
      width: "7rem",
      align: "right",
      cell: (row) => <span className="ac-num">{num(row.sessions)}</span>,
    },
    {
      key: "users",
      header: "Users",
      width: "7rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => <span className="ac-num">{num(row.users)}</span>,
    },
    {
      key: "conversions",
      header: "Conversions",
      width: "7rem",
      align: "right",
      cell: (row) => <span className="ac-num">{num(row.conversions)}</span>,
    },
  ];

  const landingColumns: Array<LedgerColumn<(typeof board.landing)[number]>> = [
    {
      key: "path",
      header: "Landing page",
      width: "20rem",
      primary: true,
      cell: (row) => <span className="break-words">{row.path}</span>,
    },
    {
      key: "impressions",
      header: "Impressions",
      width: "7rem",
      align: "right",
      hideOnMobile: true,
      // An em dash, never 0: "Search Console returned no row" and "it had zero
      // impressions" are different facts and only one of them is actionable.
      cell: (row) => <span className="ac-num">{row.impressions === null ? "—" : num(row.impressions)}</span>,
    },
    {
      key: "clicks",
      header: "Clicks",
      width: "6rem",
      align: "right",
      cell: (row) => <span className="ac-num">{row.clicks === null ? "—" : num(row.clicks)}</span>,
    },
    {
      key: "sessions",
      header: "Sessions",
      width: "6.5rem",
      align: "right",
      cell: (row) => <span className="ac-num">{num(row.sessions)}</span>,
    },
    {
      key: "gap",
      header: "Clicks − sessions",
      width: "8rem",
      align: "right",
      hideOnMobile: true,
      /**
       * The arithmetic that makes a tracking gap obvious at a glance.
       *
       * Inverted, because a positive difference (more clicks than sessions) is
       * bad news — Google saw arrivals we did not record.
       */
      cell: (row) =>
        row.clicks === null ? (
          <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
            —
          </span>
        ) : (
          <Change value={row.clicks - row.sessions} invert />
        ),
    },
    {
      key: "conversions",
      header: "Conversions",
      width: "7rem",
      align: "right",
      cell: (row) => <span className="ac-num">{num(row.conversions)}</span>,
    },
    {
      key: "verdict",
      header: "Reading",
      width: "11rem",
      cell: (row) => {
        const verdict = VERDICT[row.verdict] ?? VERDICT.healthy!;
        return (
          <span
            className="text-[length:var(--ac-text-xs)] font-semibold"
            style={{ color: verdict.tone }}
            title={verdict.title}
          >
            {verdict.label}
          </span>
        );
      },
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Google Analytics 4"
        title="Analytics"
        description={`${board.rangeLabel}, against the ${days} days before it. Yesterday is the last full day, so today is deliberately excluded — a partial day reads as a collapse in traffic.`}
      />

      <SwitchRow
        label="Window"
        options={RANGES.map((preset) => ({
          href: `/admin/analytics?range=${preset}`,
          label: `${preset} days`,
          active: preset === days,
        }))}
      />

      {board.failure && <GscNotice failure={board.failure} what="Analytics" />}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} note="cached for 30 minutes to protect the Data API quota" />

          {board.comparisonUnavailable && (
            <p role="status" className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
              The previous period did not load, so every change figure below reads as if it were
              empty. Ignore the deltas until this clears.
            </p>
          )}

          <MetricRail
            metrics={[
              {
                label: "Sessions",
                value: num(board.totals.sessions),
                delta: board.totals.sessions - board.previousTotals.sessions,
              },
              {
                label: "Users",
                value: num(board.totals.users),
                delta: board.totals.users - board.previousTotals.users,
              },
              {
                label: "Conversions",
                value: num(board.totals.conversions),
                delta: board.totals.conversions - board.previousTotals.conversions,
              },
              { label: "Engagement rate", value: pct(board.totals.engagementRate) },
            ]}
          />

          {board.correlationUnavailable && (
            <p role="status" className="mb-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-warn)" }}>
              {board.correlationUnavailable}
            </p>
          )}

          <h2 className="ac-section mb-2 mt-6">Where the traffic came from</h2>
          <Ledger
            caption="Sessions by source and medium"
            columns={channelColumns}
            rows={board.channels}
            getRowKey={(row) => `${row.source}/${row.medium}`}
            empty={{
              title: "No channel rows in this window",
              detail:
                "GA4 answered and returned nothing. On a 7-day window that can be genuine; try 90 days before concluding the property is misconfigured.",
            }}
          />

          <h2 className="ac-section mb-2 mt-8">Landing pages, against Search Console</h2>
          <p className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            The join neither tool does on its own. Clicks without sessions is a tracking or redirect
            fault; sessions without conversions is a page problem; conversions with few clicks is
            where more visibility pays back. Hover a reading for what to do about it.
          </p>
          <CapNote shown={board.landing.length} total={board.landing.length} what="landing pages" />
          <Ledger
            caption="Landing pages with Search Console impressions and clicks"
            columns={landingColumns}
            rows={board.landing}
            getRowKey={(row) => row.path}
            empty={{
              title: "No landing pages in this window",
              detail:
                "GA4 returned no landing-page rows. If sessions above are non-zero, the property is probably missing the landing-page dimension for this date range.",
            }}
          />
        </>
      )}

      {board.failure?.reason === "not-configured" && (
        <div className="mt-4">
          <GscEmpty
            title="Two things to paste, once"
            detail="In Integrations → Google Analytics 4: the service-account JSON, and the numeric property id from GA4 Admin → Property Settings. Give that service account Viewer access to the property in GA4 first, or the key signs fine and every call answers 403."
          />
        </div>
      )}
    </AdminShell>
  );
}

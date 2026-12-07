import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadCtrBoard } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { toSitePath } from "@/lib/gsc/credentials";
import { RANGE_PRESETS, parseRangeDays } from "@/lib/gsc/ranges";

import { CapNote, Freshness, GscNotice, GscTabs, SwitchRow, num, pct, pos } from "../performance/gsc-ui";

/**
 * Pages that already rank and still earn nothing.
 *
 * `scripts/gsc/ctr-targets.mjs` in the panel, with one change: it sorted by
 * impressions, this sorts by the clicks the position curve says are being
 * left behind. A page at position 3 with 200 impressions and one click is a
 * bigger loss than one at position 14 with 300, and the old order put them
 * the wrong way round — which is the order somebody then worked in.
 *
 * The queries are the point of the board. A page sitting at position 4 for
 * "myp maths tutor" with no clicks needs a title that says MYP maths, and
 * that is not knowable from the page row alone.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "CTR opportunities — IBGram admin" };

export default async function GscCtrPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const query = await searchParams;
  const days = parseRangeDays(query.range ?? "90");
  const board = await loadCtrBoard(days);

  const columns: Array<LedgerColumn<(typeof board.rows)[number]>> = [
    {
      key: "url",
      header: "Page",
      width: "24rem",
      primary: true,
      cell: (row) => (
        <div className="min-w-0">
          <span className="break-words">{toSitePath(row.url)}</span>
          <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {row.queries.length
              ? row.queries
                  .slice(0, 3)
                  .map((q) => `${q.query} (${num(q.impressions)} impr, pos ${q.position.toFixed(0)})`)
                  .join(" · ")
              : "Every query for this page was anonymised by Google, so there is nothing to match a title to."}
          </p>
        </div>
      ),
    },
    {
      key: "missedClicks",
      header: "Clicks missed",
      width: "7rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num font-semibold" style={{ color: "var(--ac-warn)" }}>
          {num(Math.round(row.missedClicks))}
        </span>
      ),
    },
    { key: "impressions", header: "Impressions", width: "7rem", align: "right", cell: (row) => <span className="ac-num">{num(row.impressions)}</span> },
    { key: "clicks", header: "Clicks", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{num(row.clicks)}</span> },
    { key: "ctr", header: "CTR", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{pct(row.ctr)}</span> },
    { key: "position", header: "Position", width: "5.5rem", align: "right", cell: (row) => <span className="ac-num">{pos(row.position)}</span> },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="CTR opportunities"
        description="Pages ranking in the top 15 with a click-through rate under 2%. These do not need more content; they need a title and description that match the query Google is already matching them to."
      />
      <GscTabs current="/admin/seo/ctr-opportunities" />

      <SwitchRow
        label="Window"
        options={RANGE_PRESETS.map((preset) => ({
          href: `/admin/seo/ctr-opportunities?range=${preset}`,
          label: `${preset} days`,
          active: preset === days,
        }))}
      />

      {board.failure && <GscNotice failure={board.failure} what="The CTR board" />}
      {board.queryFailure && (
        <GscNotice
          failure={{
            reason: board.queryFailure.reason,
            message: `${board.queryFailure.message} The pages below are still correct; what is missing is the list of queries under each one.`,
          }}
          what="The per-query breakdown"
        />
      )}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} note={board.rangeLabel} />
          <MetricRail
            metrics={[
              { label: "Pages leaking clicks", value: num(board.totalRows) },
              { label: "Clicks left behind", value: num(Math.round(board.missedClicks)) },
              { label: "Window", value: `${days} days` },
            ]}
          />
          <CapNote shown={board.rows.length} total={board.totalRows} what="pages" atCeiling={board.atCeiling} />
        </>
      )}

      {/* The notice above already carries the sentence; a LedgerError under
          it would print the same thing in a second box. */}
      {!board.failure && (
      <Ledger
        caption="Pages ranking well with a low click-through rate"
        columns={columns}
        rows={board.rows}
        getRowKey={(row) => row.url}
        empty={{
          title: "No page matched the gate",
          detail:
            "Nothing ranks in the top 15 with at least 25 impressions and a CTR under 2% in this window. On a 7-day window that is usually a shortage of data rather than good news — try 90 days.",
        }}
      />
      )}
    </AdminShell>
  );
}

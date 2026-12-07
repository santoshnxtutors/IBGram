import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { loadMovement } from "../../_lib/gsc-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { toSitePath } from "@/lib/gsc/credentials";
import { RANGE_PRESETS, parseRangeDays } from "@/lib/gsc/ranges";

import { CapNote, Change, Freshness, GscNotice, GscTabs, SwitchRow, num, pos } from "../performance/gsc-ui";

/**
 * What moved, and which way.
 *
 * The site average is a dilution number — a page launch moves it without any
 * page having changed — so the useful question is never "what is the
 * average", it is "which URLs lost ground". This board answers that one.
 *
 * It deliberately includes rows that DISAPPEARED. A page that stopped
 * receiving impressions altogether is simply absent from the current window,
 * so a naive join shows only good news.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Position movement — IBGram admin" };

const STATE_LABEL: Record<string, string> = {
  gained: "Moved up",
  lost: "Moved down",
  new: "New",
  dropped: "Gone",
  flat: "Unchanged",
};

const STATE_TONE: Record<string, string> = {
  gained: "var(--ac-ok)",
  lost: "var(--ac-danger)",
  new: "var(--ac-info)",
  dropped: "var(--ac-danger)",
  flat: "var(--ac-ink-3)",
};

export default async function GscMovementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("seo.manage");

  const query = await searchParams;
  const days = parseRangeDays(query.range);
  const dimension = (Array.isArray(query.dim) ? query.dim[0] : query.dim) === "query" ? "query" : "page";
  const filter = (Array.isArray(query.state) ? query.state[0] : query.state) ?? "all";
  const board = await loadMovement(days, dimension);

  const rows = filter === "all" ? board.rows : board.rows.filter((row) => row.state === filter);
  const href = (next: { range?: number; dim?: string; state?: string }) =>
    `/admin/seo/movement?range=${next.range ?? days}&dim=${next.dim ?? dimension}&state=${next.state ?? filter}`;

  const columns: Array<LedgerColumn<(typeof rows)[number]>> = [
    {
      key: "key",
      header: dimension === "page" ? "Page" : "Query",
      width: "24rem",
      primary: true,
      cell: (row) => <span className="break-words">{dimension === "page" ? toSitePath(row.key) : row.key}</span>,
    },
    {
      key: "state",
      header: "Change",
      width: "7rem",
      cell: (row) => (
        <span className="font-semibold" style={{ color: STATE_TONE[row.state] }}>
          {STATE_LABEL[row.state]}
        </span>
      ),
    },
    {
      key: "delta",
      header: "Places",
      width: "5.5rem",
      align: "right",
      cell: (row) => <Change value={row.delta} />,
    },
    { key: "previousPosition", header: "Was", width: "5rem", align: "right", cell: (row) => <span className="ac-num">{pos(row.previousPosition)}</span> },
    { key: "position", header: "Now", width: "5rem", align: "right", cell: (row) => <span className="ac-num">{pos(row.position)}</span> },
    {
      key: "impressions",
      header: "Impressions",
      width: "8rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => (
        <span className="ac-num">
          {num(row.previousImpressions)} → {num(row.impressions)}
        </span>
      ),
    },
    {
      key: "clicks",
      header: "Clicks",
      width: "7rem",
      align: "right",
      hideOnMobile: true,
      cell: (row) => (
        <span className="ac-num">
          {num(row.previousClicks)} → {num(row.clicks)}
        </span>
      ),
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Search Console"
        title="Position movement"
        description={`${board.rangeLabel} against ${board.previousLabel}. A positive number means it moved up the results page. Rows with fewer than 10 impressions in both windows are left out — below that the position is sampling noise, not a rank.`}
      />
      <GscTabs current="/admin/seo/movement" />

      <SwitchRow
        label="Window"
        options={RANGE_PRESETS.map((preset) => ({ href: href({ range: preset }), label: `${preset} days`, active: preset === days }))}
      />
      <SwitchRow
        label="Track"
        options={[
          { href: href({ dim: "page" }), label: "Pages", active: dimension === "page" },
          { href: href({ dim: "query" }), label: "Queries", active: dimension === "query" },
        ]}
      />
      <SwitchRow
        label="Show"
        options={[
          { href: href({ state: "all" }), label: "Everything", active: filter === "all" },
          ...(["lost", "dropped", "gained", "new"] as const).map((state) => ({
            href: href({ state }),
            label: `${STATE_LABEL[state]} (${board.counts[state]})`,
            active: filter === state,
          })),
        ]}
      />

      {board.failure && <GscNotice failure={board.failure} what="The movement board" />}

      {!board.failure && (
        <>
          <Freshness fetchedAt={board.fetchedAt} cached={board.cached} />
          <MetricRail
            metrics={[
              { label: "Moved up", value: num(board.counts.gained) },
              { label: "Moved down", value: num(board.counts.lost) },
              { label: "New", value: num(board.counts.new) },
              { label: "Stopped appearing", value: num(board.counts.dropped) },
            ]}
          />
          <CapNote shown={board.rows.length} total={board.totalRows} what="rows" atCeiling={board.atCeiling} />
        </>
      )}

      {/* The notice above already carries the sentence; a LedgerError under
          it would print the same thing in a second box. */}
      {!board.failure && (
      <Ledger
        caption={`Position movement by ${dimension}`}
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.key}
        empty={{
          title: filter === "all" ? "Nothing moved enough to report" : `Nothing in this window ${STATE_LABEL[filter]?.toLowerCase()}`,
          detail:
            "Both windows loaded. Either the rows all sat within half a place of where they were, or they were below the 10-impression floor. A 7-day window is usually too short to show real movement — try 28 or 90.",
        }}
      />
      )}
    </AdminShell>
  );
}

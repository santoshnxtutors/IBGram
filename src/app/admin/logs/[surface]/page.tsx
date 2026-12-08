import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminEmptyState } from "../../_components/AdminPrimitives";
import { can, requireCapability } from "../../_lib/access";
import { exportNeedsApproval } from "../../_lib/audit";
import { listExportRequests } from "../../_lib/export";
import {
  LOG_EXPORT_PREFIX,
  LOG_SURFACES,
  isLogSurface,
  loadLogSurface,
  logCursorToken,
  logFilterHref,
  parseLogFilters,
  type LogRow,
  type LogTone,
} from "../../_lib/logs-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { Panel } from "../../_ui/page-shell";
import { StatusDot, Timestamp, type DotTone, type SpineState } from "../../_ui/marks";
import { ExportApprovals, type PendingExport } from "../ExportApprovals";
import { LogsExportButton } from "../LogsExportButton";
import { LogCapBanner, LogFilterBar, LogsFrame, recordLogView, withCursor } from "../_chrome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs | IB Gram Admin" };

/**
 * Seven surfaces, one route.
 *
 * Activity, sign-ins, searches, visits, staff work, exports and audit are seven
 * schemas answering one question — who did what, when, from where — so they are
 * normalised to a single row shape in `logs-admin.ts` and rendered once here.
 * Seven page files would have meant seven filter bars, seven cap banners and
 * seven export buttons drifting apart from each other.
 *
 * The two surfaces that genuinely differ keep their own pages: the reveal log
 * and the automation run log, whose step trace is the whole point of it.
 */

const TONE: Record<LogTone, DotTone> = {
  idle: "idle",
  info: "info",
  ok: "ok",
  warn: "warn",
  danger: "danger",
};

const SPINE: Record<LogTone, SpineState> = {
  idle: "idle",
  info: "active",
  ok: "done",
  warn: "attention",
  danger: "danger",
};

/**
 * No column declares a width, deliberately — a partial budget makes the
 * declared widths binding while the unsized ones collapse, which is how a
 * status pill ended up rendering one letter per line. Either all or none.
 */
function columnsFor(headers: { who: string; what: string; detail: string; from: string }): Array<LedgerColumn<LogRow>> {
  return [
    { key: "when", header: "When", primary: true, cell: (row) => <Timestamp value={row.at} /> },
    {
      key: "who",
      header: headers.who,
      cell: (row) =>
        row.personId ? (
          // The 360° view is one click from every row that names a person: it
          // is the question the log always leads to.
          <Link href={`/admin/logs/person/${row.personId}/`} className="underline" style={{ color: "var(--ac-navy-500)" }}>
            {row.who}
          </Link>
        ) : (
          row.who
        ),
    },
    { key: "what", header: headers.what, cell: (row) => <span className="break-words">{row.what}</span> },
    {
      key: "detail",
      header: headers.detail,
      cell: (row) =>
        row.detail ? (
          row.tone === "idle" ? (
            <span className="break-words">{row.detail}</span>
          ) : (
            <StatusDot tone={TONE[row.tone]} label={row.detail} />
          )
        ) : (
          <span style={{ color: "var(--ac-ink-3)" }}>—</span>
        ),
    },
    {
      key: "from",
      header: headers.from,
      hideOnMobile: true,
      cell: (row) => row.from ?? <span style={{ color: "var(--ac-ink-3)" }}>—</span>,
    },
  ];
}

function onlyString(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/** Fixed format, not a locale: the server and the browser can disagree, and that is a hydration error. */
function day(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export default async function LogSurfacePage({
  params,
  searchParams,
}: {
  params: Promise<{ surface: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // One door. `requireCapability` renders the 404 page itself, so a person
  // without logs.view cannot tell this route from one that does not exist —
  // including on a deep link straight to a surface.
  await requireCapability("logs.view");

  const { surface } = await params;
  if (!isLogSurface(surface)) notFound();

  const query = await searchParams;
  const filters = parseLogFilters(query, surface);
  const print = onlyString(query.print) === "1";

  /**
   * The search term is part of what was looked at, so it is recorded.
   *
   * This logged `/admin/logs/${surface}/` alone, and the omission mattered
   * most on the surface it mattered most: `loadSignIns` compiles `q` into
   * `{ email: contains(q) }`, so typing a real address and seeing rows come
   * back confirms that the address appears in the sign-in log. The displayed
   * value is masked, but a hit is the answer on its own — and the console's
   * record of the visit said only "opened the sign-ins board". The one surface
   * built to answer "who looked at what" could not answer it about itself.
   *
   * The term goes in verbatim rather than masked. Reading the Activity board
   * and searching this one both need `logs.view`, so anybody who can see a
   * recorded term could have typed it; masking it would cost the audit trail
   * its only useful content and protect nobody. `encodeURIComponent` keeps a
   * term containing `&` from reading as two parameters when somebody replays
   * the row.
   */
  const trail = filters.q?.trim()
    ? `/admin/logs/${surface}/?q=${encodeURIComponent(filters.q.trim())}`
    : `/admin/logs/${surface}/`;

  const [page, mayExport] = await Promise.all([
    loadLogSurface(surface, filters),
    can("data.export"),
    recordLogView(trail),
  ]);

  const meta = LOG_SURFACES[surface];
  const matched = page.matched ?? page.rows.length;

  // Only the exports surface carries the queue of what is waiting to leave.
  // Reading it needs `data.export`; `listExportRequests` returns nothing
  // without it rather than throwing.
  const pending: PendingExport[] =
    surface === "exports" && mayExport
      ? (await listExportRequests({ limit: 50 }))
          .filter((request) => request.status === "pending" || request.status === "approved")
          .map((request) => ({
            id: request.id,
            surface: request.surface,
            surfaceLabel: request.surfaceLabel,
            requestedBy: request.requestedBy,
            rowCount: request.rowCount,
            containsPii: request.containsPii,
            reason: request.reason,
            status: request.status,
            mine: request.mine,
            canDecide: request.canDecide,
            askedOn: day(request.createdAt),
            expiresOn: day(request.expiresAt),
            isLogExport: request.surface.startsWith(LOG_EXPORT_PREFIX),
          }))
      : [];

  // The print view prints this page, so it carries the cursor when paging back.
  const base = withCursor(logFilterHref(surface, filters), filters.before ? logCursorToken(filters.before) : null);
  const printHref = `${base}${base.includes("?") ? "&" : "?"}print=1`;

  const table = (
    <Ledger
      caption={`${meta.label}: ${meta.blurb}`}
      columns={columnsFor(meta.headers)}
      rows={page.rows}
      getRowKey={(row) => row.id}
      getRowState={(row) => SPINE[row.tone]}
      error={page.error}
      banner={<LogCapBanner surface={surface} filters={filters} page={page} />}
      empty={{
        title: page.allTime === 0 ? meta.emptyTitle : "Nothing in this window",
        detail:
          page.allTime === 0
            ? meta.emptyDetail
            : "This log has rows outside the window or the filter you picked. Widen the window, or clear the filter.",
      }}
    />
  );

  if (print) {
    return (
      <LogsFrame
        active={`/admin/logs/${surface}/`}
        title={meta.label}
        description={meta.blurb}
        print
        caption={`${page.rows.length} rows${filters.q ? ` matching "${filters.q}"` : ""}${
          filters.before ? ` from before ${filters.before.at.toISOString().slice(0, 19).replace("T", " ")} UTC` : ""
        }`}
      >
        {table}
      </LogsFrame>
    );
  }

  return (
    <LogsFrame
      active={`/admin/logs/${surface}/`}
      title={meta.label}
      description={meta.blurb}
      print={false}
      printHref={printHref}
      actions={
        mayExport && !page.notMigrated ? (
          <LogsExportButton
            noun={meta.noun}
            request={{ surface, window: filters.window, kind: filters.kind, q: filters.q }}
            rowCount={matched}
            needsApproval={exportNeedsApproval(matched, false)}
          />
        ) : null
      }
    >
      {page.notMigrated ? (
        <AdminEmptyState
          title="This log is not on this environment yet"
          detail="The migration that creates its table has not been run here. The console is fine; there is simply nothing to read until it has."
        />
      ) : (
        <>
          <LogFilterBar surface={surface} filters={filters} />

          {surface === "exports" && mayExport && (
            <Panel className="mb-4">
              <p className="ac-section mb-2">Waiting for sign-off</p>
              <ExportApprovals requests={pending} />
            </Panel>
          )}

          {table}
        </>
      )}
    </LogsFrame>
  );
}

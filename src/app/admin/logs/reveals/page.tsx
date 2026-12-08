import Link from "next/link";

import { prisma } from "@/lib/db";

import { AdminEmptyState } from "../../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { can, requireCapability } from "../../_lib/access";
import { REVEAL_DAILY_CAP, exportNeedsApproval } from "../../_lib/audit";
import {
  LOG_SURFACES,
  isNotMigrated,
  loadLogSurface,
  logCursorToken,
  logFilterHref,
  parseLogFilters,
  type LogRow,
} from "../../_lib/logs-admin";
import { LogsExportButton } from "../LogsExportButton";
import { LogCapBanner, LogFilterBar, LogsFrame, recordLogView, withCursor } from "../_chrome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reveal log | IB Gram Admin" };

const COLUMNS: Array<LedgerColumn<LogRow>> = [
  { key: "when", header: "When", primary: true, cell: (row) => <Timestamp value={row.at} /> },
  {
    key: "who",
    header: "Who",
    cell: (row) =>
      row.personId ? (
        <Link href={`/admin/logs/person/${row.personId}/`} className="underline" style={{ color: "var(--ac-navy-500)" }}>
          {row.who}
        </Link>
      ) : (
        row.who
      ),
  },
  { key: "what", header: "Revealed", cell: (row) => <span className="break-words">{row.what}</span> },
  { key: "subject", header: "Record", cell: (row) => <span className="break-words">{row.record ?? "—"}</span> },
  { key: "reason", header: "Reason", cell: (row) => <span className="break-words">{row.detail}</span> },
  { key: "ip", header: "From", hideOnMobile: true, cell: (row) => row.from ?? "—" },
];

/**
 * Who read whose contact details, and why.
 *
 * This is the page that makes masking meaningful: masking without a readable
 * reveal log is theatre, because the data is still one click away and nobody
 * can tell afterwards who took it.
 */
export default async function RevealLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // logs.view, not pii.reveal: reading the log and revealing are separate
  // powers, and an auditor should be able to do the first without the second.
  await requireCapability("logs.view");

  const query = await searchParams;
  const filters = parseLogFilters(query, "reveals");
  const print = query.print === "1";
  // The search term is part of what was looked at, as on every other surface.
  const trail = filters.q ? `/admin/logs/reveals/?q=${encodeURIComponent(filters.q)}` : "/admin/logs/reveals/";

  const [page, mayExport, daily] = await Promise.all([
    loadLogSurface("reveals", filters),
    can("data.export"),
    loadDailyUse(),
    recordLogView(trail),
  ]);

  const meta = LOG_SURFACES.reveals;
  const matched = page.matched ?? page.rows.length;
  const base = withCursor(logFilterHref("reveals", filters), filters.before ? logCursorToken(filters.before) : null);

  const table = (
    <Ledger
      caption="Reveals, newest first"
      columns={COLUMNS}
      rows={page.rows}
      getRowKey={(row) => row.id}
      error={page.error}
      banner={<LogCapBanner surface="reveals" filters={filters} page={page} />}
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
        active="/admin/logs/reveals/"
        title="Reveal log"
        description={meta.blurb}
        print
        caption={`${page.rows.length} reveals${filters.q ? ` matching "${filters.q}"` : ""}`}
      >
        {table}
      </LogsFrame>
    );
  }

  return (
    <LogsFrame
      active="/admin/logs/reveals/"
      title="Reveal log"
      description={`Every time a masked contact detail was unmasked, by whom and why. Each person may reveal ${REVEAL_DAILY_CAP} times in a rolling 24 hours.`}
      print={false}
      printHref={`${base}${base.includes("?") ? "&" : "?"}print=1`}
      actions={
        mayExport && !page.notMigrated ? (
          <LogsExportButton
            noun={meta.noun}
            request={{ surface: "reveals", window: filters.window, kind: filters.kind, q: filters.q }}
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
          {daily && (
            <MetricRail
              metrics={[
                { label: "Last 24h", value: daily.total },
                { label: "People, 24h", value: daily.people },
                { label: "Busiest, 24h", value: daily.busiest ? `${daily.busiest.name} (${daily.busiest.count})` : "—" },
                {
                  label: "Near the cap",
                  value: daily.busiest && daily.busiest.count >= REVEAL_DAILY_CAP * 0.8 ? "yes" : "no",
                },
              ]}
            />
          )}
          <LogFilterBar surface="reveals" filters={filters} />
          {table}
        </>
      )}
    </LogsFrame>
  );
}

/**
 * Name the actor without printing an address.
 *
 * Two ids reach this column as email addresses: the cutover owner's
 * `env:${ADMIN_USERNAME}`, and a StaffMember with no first/last name whose
 * username is an email. This page is readable with `logs.view` alone — on
 * purpose, so an auditor who may NOT reveal a contact detail can still read the
 * log — so printing an address here hands that auditor the one thing the console
 * masks everywhere else, with no reveal and no reason recorded. The local part
 * identifies the actor just as uniquely (there is one env owner, and usernames
 * are unique), and the full id stays in RevealLog.staffId for forensics.
 */
function actorLabel(name: string): string {
  const at = name.indexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * The 24-hour window and who used it most, counted in the database rather than
 * off the visible page, so the rail does not change with the filter or the cap.
 *
 * Outside the component, with `now` as a parameter, because reading the clock
 * during render is impure. null before the table exists; the page says so.
 */
async function loadDailyUse(now: number = Date.now()): Promise<{
  total: number;
  people: number;
  busiest: { name: string; count: number } | null;
} | null> {
  let groups: Array<{ staffId: string; _count: { _all: number } }>;
  try {
    // Assigned through a const: Prisma's groupBy types go circular when the
    // target's type drives the inference.
    const rows = await prisma.revealLog.groupBy({
      by: ["staffId"],
      where: { createdAt: { gte: new Date(now - 24 * 60 * 60 * 1000) } },
      _count: { _all: true },
      orderBy: { staffId: "asc" },
    });
    groups = rows;
  } catch (error) {
    if (isNotMigrated(error)) return null;
    throw error;
  }

  let top: (typeof groups)[number] | null = null;
  for (const group of groups) if (!top || group._count._all > top._count._all) top = group;

  let name: string | null = null;
  if (top) {
    // RevealLog.staffId carries no foreign key (it also holds `env:` ids during
    // the cutover), so the name is resolved separately rather than joined.
    if (top.staffId.startsWith("env:")) {
      name = `${actorLabel(top.staffId.slice(4))} (env owner)`;
    } else {
      const member = await prisma.staffMember.findUnique({
        where: { id: top.staffId },
        select: { user: { select: { username: true, firstName: true, lastName: true } } },
      });
      const full = member ? [member.user.firstName, member.user.lastName].filter(Boolean).join(" ") : "";
      name = actorLabel(full || member?.user.username || top.staffId);
    }
  }

  return {
    total: groups.reduce((sum, group) => sum + group._count._all, 0),
    people: groups.length,
    busiest: top && name ? { name, count: top._count._all } : null,
  };
}

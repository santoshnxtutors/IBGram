import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { maskRecord } from "../_lib/masking";
import { redactMoney } from "../_lib/money-fields";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audit logs | IB Gram Admin" };

const PAGE_SIZE = 200;

/**
 * Every change anybody made, read straight out of Postgres.
 *
 * This page used to fetch from `_lib/admin-api-client`, which calls an external
 * `BACKEND_URL` service that no longer exists — so it rendered "Backend
 * unavailable: BACKEND_UNREACHABLE" above an empty table while claiming to be a
 * "live audit trail from PostgreSQL". The audit spine has been a Prisma table
 * since Phase 1A; every mutation writes its row in the same transaction as the
 * change, so reading `AuditLog` directly is both correct and the only source
 * that can be trusted to match what actually happened.
 *
 * It also had no capability gate. The rail hides it without `logs.view`, but
 * hiding is a courtesy and the route is the boundary — anybody who knew the URL
 * could read the whole trail.
 */

type Row = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: Date;
  actorName: string;
};

const COLUMNS: Array<LedgerColumn<Row>> = [
  { key: "when", header: "When", primary: true, cell: (row) => <Timestamp value={row.createdAt} /> },
  { key: "who", header: "Who", cell: (row) => row.actorName },
  { key: "action", header: "Action", cell: (row) => row.action },
  {
    key: "target",
    header: "Target",
    cell: (row) => (row.entityId ? `${row.entityType}:${row.entityId.slice(0, 12)}` : row.entityType),
  },
  { key: "detail", header: "Detail", hideOnMobile: true, cell: (row) => detailLabel(row) },
  { key: "ip", header: "From", hideOnMobile: true, cell: (row) => row.ipAddress ?? "—" },
];

export default async function AuditLogsPage() {
  await requireCapability("logs.view");
  // A refund's metadata carries its amount, a payout's its net. `logs.view` is
  // not finance, so without money.view those keys are dropped before render.
  const showMoney = await can("money.view");

  let rows: Row[] = [];
  let total = 0;
  let loadError: string | null = null;

  try {
    const [logs, count] = await Promise.all([
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: PAGE_SIZE,
        // Never a blanket select: the actor's User row carries a passwordHash.
        // `beforeJson`/`afterJson` are deliberately left out too — a full column
        // diff of a lead is a second copy of its contact details, and this page
        // is readable with `logs.view` alone.
        select: {
          id: true,
          action: true,
          entityType: true,
          entityId: true,
          metadata: true,
          ipAddress: true,
          requestId: true,
          createdAt: true,
          actor: { select: { username: true, firstName: true, lastName: true } },
        },
      }),
      prisma.auditLog.count(),
    ]);

    rows = logs.map((log) => ({
      id: log.id,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      metadata: showMoney ? log.metadata : redactMoney(log.metadata, log.entityType),
      ipAddress: log.ipAddress,
      requestId: log.requestId,
      createdAt: log.createdAt,
      actorName: actorLabel(log.actor),
    }));
    total = count;
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the audit trail.";
  }

  const { last24h, actions } = summarise(rows);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Logs"
        title="Admin activity"
        description="Every change anybody made, written in the same transaction as the change itself. Newest first."
      />

      <MetricRail
        metrics={[
          { label: "Total recorded", value: total },
          { label: "Shown here", value: rows.length },
          { label: "Last 24h", value: last24h },
          { label: "Kinds of action", value: actions },
          { label: "People", value: new Set(rows.map((row) => row.actorName)).size },
        ]}
      />

      <Ledger
        caption="Audit trail, newest first"
        columns={COLUMNS}
        rows={rows}
        getRowKey={(row) => row.id}
        error={loadError}
        empty={{
          title: "Nothing recorded yet",
          detail:
            "Every change made through the console writes a row here, in the same transaction as the change. Edit something and it will appear.",
        }}
      />
    </AdminShell>
  );
}

/**
 * Name the actor without printing an address.
 *
 * The same rule as the reveal log: this page needs `logs.view`, which is a
 * lower bar than `pii.reveal`, so printing a full address here would hand an
 * auditor the one thing the console masks everywhere else — with no reveal
 * recorded. A username is unique, so it identifies the actor just as well.
 */
function actorLabel(
  actor: { username: string; firstName: string | null; lastName: string | null } | null,
): string {
  if (!actor) return "system";
  const name = [actor.firstName, actor.lastName].filter(Boolean).join(" ").trim();
  const label = name || actor.username;
  const at = label.indexOf("@");
  return at > 0 ? label.slice(0, at) : label;
}

/**
 * The metadata, masked.
 *
 * `maskRecord` rather than a raw `JSON.stringify`: an audit row's metadata
 * carries whatever the mutation chose to record, and some of those carry a
 * phone number or an address. It recurses, so a nested `{ before: { email } }`
 * is masked too.
 */
function detailLabel(row: Row): string {
  if (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)) {
    try {
      const masked = maskRecord(row.metadata as Record<string, unknown>);
      const text = JSON.stringify(masked);
      // Long enough to be useful in the column, short enough not to blow the
      // row height out; the full row stays in the database for forensics.
      return text.length > 160 ? `${text.slice(0, 160)}…` : text;
    } catch {
      return "—";
    }
  }
  return row.requestId ? `req=${row.requestId.slice(0, 8)}` : "—";
}

/**
 * Outside the component, with `now` as a parameter, because reading the clock
 * during render is impure — the same rule that moved the reveal log's summary
 * and the Ledger's timestamp helper out of their components.
 */
function summarise(rows: Row[], now: number = Date.now()): { last24h: number; actions: number } {
  const dayAgo = now - 24 * 60 * 60 * 1000;
  return {
    last24h: rows.filter((row) => row.createdAt.getTime() >= dayAgo).length,
    actions: new Set(rows.map((row) => row.action)).size,
  };
}

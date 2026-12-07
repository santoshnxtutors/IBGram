import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money/decimal";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminFilterBar, adminFilterHref } from "../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../_lib/access";
import { Panel, Section, MetricRail } from "../_ui/page-shell";
import { Ledger, LedgerError, type LedgerColumn } from "../_ui/ledger";
import { clampPage, offsetFor, parsePage } from "../_ui/ledger-state";
import { Ref, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { ResolveControl, SettlementImportPanel } from "./ReconciliationDesk";
import { describeResolution } from "./resolutions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reconciliation | IB Gram Admin" };

const BASE_PATH = "/admin/reconciliation";

/**
 * Reconciliation — Razorpay's settlement report against our ledger.
 *
 * The question this page answers is the one nothing else in the console can:
 * did the money the gateway says it sent us match the money we think we took?
 * Both directions matter and they fail differently —
 *
 *   - the gateway settled a payment we have no row for, so a webhook was lost
 *     and somebody paid for tuition we never credited them with;
 *   - we recorded a payment that never settled, so revenue is overstated and
 *     the error only surfaces when a bank statement is reconciled months later.
 *
 * Every disagreement becomes a `SettlementRecord` row and stays in the queue
 * until somebody writes down what it was. The comparison itself is
 * `reconcile()` in src/lib/money; this page is the desk around it.
 */

/** The statuses a mismatch can hold, in the order they are worth reading. */
const STATUS_LABEL: Record<string, string> = {
  missing_locally: "Settled, no payment row",
  amount_mismatch: "Amounts disagree",
  missing_at_gateway: "Paid here, never settled",
  matched: "Matched",
};

const STATUS_TONE: Record<string, DotTone> = {
  missing_locally: "danger",
  amount_mismatch: "warn",
  missing_at_gateway: "warn",
  matched: "ok",
};

/** `Object.hasOwn`, because `matchStatus` is a free-text column. */
function statusLabel(value: string): string {
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

const VIEWS = {
  open: "Open",
  resolved: "Resolved",
  matched: "Matched lines",
} as const;

type ViewName = keyof typeof VIEWS;

function parseView(value: string | undefined): ViewName {
  return value && Object.hasOwn(VIEWS, value) ? (value as ViewName) : "open";
}

type Row = {
  id: string;
  settlementRef: string;
  gatewayPaymentId: string | null;
  orderId: string | null;
  amount: unknown;
  currency: string;
  settledAt: Date;
  matchStatus: string;
  resolvedAt: Date | null;
  resolution: string | null;
  importedAt: Date;
  resolvedBy: { user: { username: string } } | null;
  /** Our side, attached in a second pass — see `attachPayments`. */
  ours?: { amount: unknown; currency: string; customerEmail: string } | null;
};

/**
 * What WE recorded, for the rows on screen.
 *
 * `SettlementRecord` stores one amount — the gateway's — because that is what
 * the report said, and the report is the document being filed. An
 * `amount_mismatch` row showing only one of the two numbers is useless in a
 * queue, so our side is read back here and printed beside it. Two amounts in
 * two right-aligned columns; the page does no arithmetic on either.
 */
async function attachPayments(rows: Row[]): Promise<void> {
  const gatewayIds = rows.map((row) => row.gatewayPaymentId).filter((id): id is string => Boolean(id));
  const orderIds = rows.map((row) => row.orderId).filter((id): id is string => Boolean(id));
  if (gatewayIds.length === 0 && orderIds.length === 0) return;

  const payments = await prisma.payment.findMany({
    where: {
      OR: [
        ...(gatewayIds.length > 0 ? [{ gatewayPaymentId: { in: gatewayIds } }] : []),
        ...(orderIds.length > 0 ? [{ orderId: { in: orderIds } }] : []),
      ],
    },
    select: { orderId: true, gatewayPaymentId: true, amount: true, currency: true, customerEmail: true },
  });

  const byGateway = new Map<string, (typeof payments)[number]>();
  const byOrder = new Map<string, (typeof payments)[number]>();
  for (const payment of payments) {
    if (payment.gatewayPaymentId) byGateway.set(payment.gatewayPaymentId, payment);
    byOrder.set(payment.orderId, payment);
  }

  for (const row of rows) {
    const found =
      (row.gatewayPaymentId ? byGateway.get(row.gatewayPaymentId) : undefined) ??
      (row.orderId ? byOrder.get(row.orderId) : undefined);
    row.ours = found ? { amount: found.amount, currency: found.currency, customerEmail: found.customerEmail } : null;
  }
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("money.view");

  const query = (await searchParams) ?? {};
  const view = parseView(typeof query.show === "string" ? query.show : undefined);
  const canResolve = await can("money.approve");

  const where =
    view === "resolved"
      ? { resolvedAt: { not: null } }
      : view === "matched"
        ? { matchStatus: "matched" }
        : { resolvedAt: null, matchStatus: { not: "matched" } };

  let rows: Row[] = [];
  let total = 0;
  let open = 0;
  let resolved = 0;
  let byStatus: Array<{ matchStatus: string; _count: number }> = [];
  let lastImport: Date | null = null;
  let error: string | null = null;

  const requested = parsePage(query);
  let pageState = requested;

  try {
    const counts = await prisma.settlementRecord.groupBy({
      by: ["matchStatus"],
      where: { resolvedAt: null, matchStatus: { not: "matched" } },
      _count: { _all: true },
    });
    byStatus = counts.map((entry) => ({ matchStatus: entry.matchStatus, _count: entry._count._all }));
    open = byStatus.reduce((sum, entry) => sum + entry._count, 0);

    const [inView, everResolved, latest] = await Promise.all([
      prisma.settlementRecord.count({ where }),
      prisma.settlementRecord.count({ where: { resolvedAt: { not: null } } }),
      prisma.settlementRecord
        .findFirst({ orderBy: { importedAt: "desc" }, select: { importedAt: true } })
        .then((record) => record?.importedAt ?? null),
    ]);
    total = inView;
    resolved = everResolved;
    lastImport = latest;

    pageState = clampPage(requested, total);
    rows = await prisma.settlementRecord.findMany({
      where,
      // Oldest disagreement first: a mismatch that has sat for three weeks is
      // the one costing money, and newest-first buries it on page four.
      orderBy: [{ settledAt: "asc" }, { settlementRef: "asc" }],
      skip: offsetFor(pageState),
      take: pageState.pageSize,
      select: {
        id: true,
        settlementRef: true,
        gatewayPaymentId: true,
        orderId: true,
        amount: true,
        currency: true,
        settledAt: true,
        matchStatus: true,
        resolvedAt: true,
        resolution: true,
        importedAt: true,
        // Never a blanket select on User — it carries passwordHash.
        resolvedBy: { select: { user: { select: { username: true } } } },
      },
    });
    await attachPayments(rows);
  } catch (caught) {
    if (!isMissingTableError(caught)) throw caught;
    error =
      "The reconciliation tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }

  const countOf = (status: string) =>
    byStatus.find((entry) => entry.matchStatus === status)?._count ?? 0;

  const columns: Array<LedgerColumn<Row>> = [
    {
      key: "line",
      header: "Settlement line",
      width: "16rem",
      primary: true,
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <Ref value={row.gatewayPaymentId ?? row.orderId ?? row.settlementRef} />
          <span className="truncate" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {row.settlementRef.startsWith("unsettled:") ? "No gateway batch" : row.settlementRef}
            {row.ours?.customerEmail ? ` · ${row.ours.customerEmail}` : ""}
          </span>
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "13rem",
      cell: (row) => <StatusDot tone={statusTone(row.matchStatus)} label={statusLabel(row.matchStatus)} />,
    },
    {
      key: "gateway",
      header: "Gateway says",
      width: "9rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num tabular-nums">
          {row.matchStatus === "missing_at_gateway" ? "—" : formatMoney(row.amount as string, row.currency)}
        </span>
      ),
    },
    {
      key: "ours",
      header: "We recorded",
      width: "9rem",
      align: "right",
      cell: (row) => (
        <span className="ac-num tabular-nums" style={row.ours ? undefined : { color: "var(--ac-ink-3)" }}>
          {row.matchStatus === "missing_at_gateway"
            ? formatMoney(row.amount as string, row.currency)
            : row.ours
              ? formatMoney(row.ours.amount as string, row.ours.currency)
              : "no row"}
        </span>
      ),
    },
    {
      key: "settledAt",
      header: "Settled",
      width: "8rem",
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.settledAt} />,
    },
    {
      key: "resolution",
      header: canResolve && view === "open" ? "Resolve" : "Resolution",
      width: "20rem",
      cell: (row) => {
        if (row.resolvedAt) {
          const note = describeResolution(row.resolution);
          return (
            <span className="flex min-w-0 flex-col gap-0.5">
              <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600 }}>{note.label}</span>
              <span className="truncate" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {note.reason}
                {row.resolvedBy ? ` — ${row.resolvedBy.user.username}` : ""}
              </span>
            </span>
          );
        }
        if (row.matchStatus === "matched") {
          return <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>Nothing to do</span>;
        }
        if (!canResolve) {
          return (
            <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
              Needs approval rights
            </span>
          );
        }
        return <ResolveControl id={row.id} label={row.gatewayPaymentId ?? row.orderId ?? row.settlementRef} />;
      },
    },
  ];

  const filters = (Object.entries(VIEWS) as Array<[ViewName, string]>).map(([value, label]) => ({
    label,
    href: adminFilterHref(BASE_PATH, { show: view }, "show", value),
    active: view === value,
    count: value === "open" ? open : value === "resolved" ? resolved : undefined,
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Reconciliation"
        description="Razorpay's settlement report against our payments. Every disagreement stays in the queue until somebody writes down what it was."
      />

      {error ? (
        <LedgerError message={error} />
      ) : (
        <>
          <MetricRail
            metrics={[
              { label: "Open mismatches", value: open },
              { label: "Settled, no payment row", value: countOf("missing_locally") },
              { label: "Amounts disagree", value: countOf("amount_mismatch") },
              { label: "Paid here, never settled", value: countOf("missing_at_gateway") },
              { label: "Resolved", value: resolved },
            ]}
          />

          <Section label="Import a settlement report">
            <Panel>
              <SettlementImportPanel />
              <p className="mt-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {lastImport ? (
                  <>
                    Last import <Timestamp value={lastImport} />. Re-importing the same report changes
                    nothing — the settlement reference and payment id are unique together.
                  </>
                ) : (
                  <>
                    Nothing has been imported yet. Razorpay · Settlements · Download report gives the
                    CSV this reads.
                  </>
                )}
              </p>
            </Panel>
          </Section>

          <AdminFilterBar filters={filters} />

          <Ledger
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowState={(row) =>
              row.resolvedAt ? "done" : row.matchStatus === "missing_locally" ? "danger" : row.matchStatus === "matched" ? "idle" : "attention"
            }
            caption="Settlement reconciliation queue"
            empty={{
              title: view === "open" ? "The mismatch queue is empty" : "Nothing here",
              detail:
                view === "open"
                  ? "Either every settlement line agrees with our payments, or no report has been imported yet."
                  : "Try another view.",
            }}
            basePath={BASE_PATH}
            query={query}
            total={total}
            pageState={pageState}
          />
        </>
      )}
    </AdminShell>
  );
}

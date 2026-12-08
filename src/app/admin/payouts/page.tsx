import { prisma } from "@/lib/db";
import { add, formatMoney, round, toMoney } from "@/lib/money/decimal";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { payoutStatement, type StatementLine, type StatementView } from "../_lib/payout-actions";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { Ref, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { PayoutRowActions, PayoutRunForm } from "./PayoutsClient";
import { PayeeDetails } from "./PayeeDetails";
import { defaultPeriod } from "./period";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payouts | IB Gram Admin" };

/**
 * What every tutor is owed, and what has been sent.
 *
 * The figures on this page are never computed here. `buildPayout` produces the
 * statement, `verifyPayout` says whether it adds up, and this page renders the
 * stored row plus — on request — the re-derived statement beside it. That
 * separation is the point: a tutor who disputes a figure is shown the lines and
 * the rule that priced each one, instead of being told the database says so.
 *
 * Amounts arrive from Prisma as Decimals and leave as text through
 * `formatMoney` at the last moment. No `Number()` touches an amount anywhere on
 * this page.
 */

type PayoutRow = {
  id: string;
  tutorId: string;
  periodStart: Date;
  periodEnd: Date;
  grossAmount: unknown;
  commission: unknown;
  netAmount: unknown;
  currency: string;
  sessionCount: number;
  status: string;
  method: string;
  reference: string | null;
  approvedAt: Date | null;
  paidAt: Date | null;
  updatedAt: Date;
  tutor: { displayName: string } | null;
};

const STATUS_TONE: Record<string, DotTone> = {
  draft: "warn",
  approved: "info",
  paid: "ok",
  failed: "danger",
  cancelled: "idle",
};

/** `Object.hasOwn`: `status` is a free-text column, not an enum. */
function statusTone(status: string): DotTone {
  return Object.hasOwn(STATUS_TONE, status) ? STATUS_TONE[status]! : "idle";
}

function spineFor(status: string): "idle" | "active" | "attention" | "danger" | "done" {
  if (status === "paid") return "done";
  if (status === "draft") return "attention";
  if (status === "failed") return "danger";
  if (status === "approved") return "active";
  return "idle";
}

/**
 * Every column declares a width, or none may.
 *
 * A partial budget makes the declared widths binding under
 * `table-layout: fixed` while the unsized ones collapse — which is how a
 * button column once rendered one letter per line. Money columns are
 * right-aligned so the decimal points line up down the page.
 */
const COLUMNS: Array<LedgerColumn<PayoutRow>> = [
  {
    key: "tutor",
    header: "Tutor",
    width: "14rem",
    primary: true,
    cell: (row) => row.tutor?.displayName ?? row.tutorId,
  },
  {
    key: "period",
    header: "Period",
    width: "11rem",
    cell: (row) => (
      <span>
        <Timestamp value={row.periodStart} /> → <Timestamp value={row.periodEnd} />
      </span>
    ),
  },
  { key: "sessions", header: "Sessions", width: "6rem", align: "right", cell: (row) => row.sessionCount },
  {
    key: "gross",
    header: "Gross",
    width: "8rem",
    align: "right",
    cell: (row) => formatMoney(toMoney(row.grossAmount), row.currency),
  },
  {
    key: "commission",
    header: "Commission",
    width: "8rem",
    align: "right",
    cell: (row) => formatMoney(toMoney(row.commission), row.currency),
  },
  {
    key: "net",
    header: "Net to tutor",
    width: "9rem",
    align: "right",
    cell: (row) => formatMoney(toMoney(row.netAmount), row.currency),
  },
  {
    key: "status",
    header: "State",
    width: "7rem",
    cell: (row) => <StatusDot tone={statusTone(row.status)} label={row.status} />,
  },
  {
    key: "reference",
    header: "Reference",
    width: "10rem",
    cell: (row) => (row.reference ? <Ref value={row.reference} /> : "—"),
  },
  {
    key: "actions",
    header: "Decision",
    width: "15rem",
    cell: (row) => (
      <PayoutRowActions
        payoutId={row.id}
        status={row.status}
        who={row.tutor?.displayName ?? row.tutorId}
        net={formatMoney(toMoney(row.netAmount), row.currency)}
      />
    ),
  },
];

/**
 * The statement's own lines: one row per payment, with the rate that priced it.
 *
 * Declared here rather than inline so the column type is explicit and the
 * array is not rebuilt on every render. Same width rule as above — all or none.
 */
const STATEMENT_COLUMNS: Array<LedgerColumn<StatementLine>> = [
  { key: "id", header: "Payment", width: "13rem", primary: true, cell: (line) => <Ref value={line.id} /> },
  { key: "earnedAt", header: "Earned", width: "8rem", cell: (line) => line.earnedAt },
  { key: "gross", header: "Gross", width: "8rem", align: "right", cell: (line) => line.gross },
  { key: "rate", header: "Rate", width: "10rem", align: "right", cell: (line) => line.rate },
  { key: "commission", header: "Commission", width: "8rem", align: "right", cell: (line) => line.commission },
  { key: "net", header: "Net", width: "8rem", align: "right", cell: (line) => line.net },
  { key: "source", header: "Priced by", width: "12rem", cell: (line) => line.source },
];

export default async function AdminPayoutsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("money.view");

  const query = (await searchParams) ?? {};
  const openId = typeof query.statement === "string" ? query.statement : null;

  let rows: PayoutRow[] = [];
  let loadError: string | null = null;

  try {
    rows = (await prisma.payout.findMany({
      orderBy: [{ periodEnd: "desc" }, { status: "asc" }, { id: "asc" }],
      take: 200,
      select: {
        id: true,
        tutorId: true,
        periodStart: true,
        periodEnd: true,
        grossAmount: true,
        commission: true,
        netAmount: true,
        currency: true,
        sessionCount: true,
        status: true,
        method: true,
        reference: true,
        approvedAt: true,
        paidAt: true,
        updatedAt: true,
        // Named columns only. A blanket select on a related User carries
        // passwordHash; Tutor is safe but the habit is the protection.
        tutor: { select: { displayName: true } },
      },
    })) as PayoutRow[];
  } catch (caught) {
    loadError = isMissingTableError(caught)
      ? "Payouts are not available on this environment yet — the Phase 5 migration has not been run."
      : caught instanceof Error
        ? caught.message
        : "Could not load payouts.";
  }

  // Sums over Decimals, never over numbers: a rupee total built with `+` drifts
  // by fractions of a paisa per row and stops matching the rows above it.
  //
  // And over ONE currency, for the same reason the run refuses to put two
  // currencies on one statement: adding ₹ to $ produces a figure that is not
  // money in either, and formatting that sum as rupees makes it look like one.
  // When the page holds more than one, the totals say which currency they are.
  const currencies = [...new Set(rows.map((row) => row.currency))].sort();
  const currency = currencies[0] ?? "INR";
  const inCurrency = rows.filter((row) => row.currency === currency);
  const only = currencies.length > 1 ? ` (${currency})` : "";

  const owed = round(
    add(
      ...inCurrency
        .filter((row) => row.status !== "paid" && row.status !== "cancelled")
        .map((row) => toMoney(row.netAmount)),
    ),
  );
  const paid = round(add(...inCurrency.filter((row) => row.status === "paid").map((row) => toMoney(row.netAmount))));
  const commission = round(add(...inCurrency.map((row) => toMoney(row.commission))));

  const statement: StatementView | null = openId ? await payoutStatement(openId) : null;
  const period = defaultPeriod();

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Payouts"
        description="One statement per tutor per period. Commission comes from the rules, not from this page — open a statement to see which rule priced each session. Approving needs a reason; marking paid needs the bank's reference."
      />

      <MetricRail
        metrics={[
          { label: "Statements", value: rows.length },
          { label: `Awaiting payment${only}`, value: formatMoney(owed, currency) },
          { label: `Paid${only}`, value: formatMoney(paid, currency) },
          { label: `Commission kept${only}`, value: formatMoney(commission, currency) },
          { label: "Drafts", value: rows.filter((row) => row.status === "draft").length },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Payouts unavailable" detail={loadError} />
      ) : (
        <>
          <Section label="Statements">
            <Ledger
              caption="Tutor payout statements"
              columns={COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => spineFor(row.status)}
              getRowHref={(row) => `/admin/payouts/?statement=${row.id}`}
              empty={{
                title: "No statements yet",
                detail:
                  "Run a period below. A statement is drafted for every tutor with paid earnings in it, and nothing is paid until somebody approves it.",
              }}
            />
          </Section>

          {statement && (
            <Section label="Statement">
              {statement.ok ? (
                <Panel>
                  <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                    {statement.period} · {statement.sessionCount} session(s) · {statement.status}
                  </p>
                  <p className="ac-num mt-2" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
                    {statement.gross} gross − {statement.commission} commission = <strong>{statement.net}</strong>
                  </p>

                  {statement.problems.length > 0 && (
                    <ul className="mt-3" style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-sm)" }}>
                      {/* The reason approval will refuse. Shown here so it is
                          read before the dialog is opened, not after. */}
                      {statement.problems.map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  )}

                  <PayeeDetails payoutId={statement.payoutId} payee={statement.payee} />

                  <Ledger
                    className="mt-3"
                    caption="Statement lines"
                    columns={STATEMENT_COLUMNS}
                    rows={statement.lines}
                    getRowKey={(line) => line.id}
                    empty={{
                      title: "No earnings in this period",
                      detail: "The statement is for nothing, which is why its net is zero.",
                    }}
                  />
                </Panel>
              ) : (
                <AdminEmptyState title="Statement unavailable" detail={statement.error} />
              )}
            </Section>
          )}

          <Section label="Draft a period">
            <PayoutRunForm defaultStart={period.start} defaultEnd={period.end} />
          </Section>
        </>
      )}
    </AdminShell>
  );
}

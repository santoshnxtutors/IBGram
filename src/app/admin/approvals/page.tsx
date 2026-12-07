import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { add, formatMoney, round, toMoney } from "@/lib/money/decimal";
import { lateStartNote, lateStartsFor, type LateStart } from "@/lib/money/late-start";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail, Section } from "../_ui/page-shell";
import { Ref, StatusDot, Timestamp } from "../_ui/marks";
import { ApprovalActions } from "./ApprovalsClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approvals | IB Gram Admin" };

/**
 * Every money decision waiting on a person, in one list.
 *
 * The reason this page exists rather than leaving each approval on its own
 * surface: an approval nobody can find is an approval that gets granted by
 * whoever happens to be on the screen that offers it, and the control the
 * spec asks for — a typed reason and an explicit confirm, on every money
 * decision — is only real if there is one place that shows them all. If an
 * approval can be granted somewhere else without a reason, this queue is
 * decoration.
 *
 * Oldest first, deliberately. A refund waiting three days is a parent who has
 * been told the money is coming, and sorting by amount would bury them under
 * whatever is largest.
 */

type QueueRow = {
  key: string;
  kind: "refund" | "payout";
  id: string;
  what: string;
  who: string;
  /** Formatted on the server — an amount never crosses to the client as a number. */
  amount: string;
  detail: string;
  asked: string;
  waitingSince: Date;
};

/** Every column sized, money right-aligned. A partial budget crushes the rest. */
const COLUMNS: Array<LedgerColumn<QueueRow>> = [
  { key: "what", header: "Decision", width: "9rem", primary: true, cell: (row) => row.what },
  { key: "who", header: "Who", width: "13rem", cell: (row) => row.who },
  { key: "amount", header: "Amount", width: "9rem", align: "right", cell: (row) => row.amount },
  { key: "detail", header: "Why / period", width: "20rem", cell: (row) => row.detail },
  { key: "asked", header: "Raised by", width: "10rem", cell: (row) => row.asked },
  {
    key: "waiting",
    header: "Waiting",
    width: "8rem",
    cell: (row) => <Timestamp value={row.waitingSince} />,
  },
  { key: "ref", header: "Record", width: "11rem", cell: (row) => <Ref value={row.id} /> },
  {
    key: "actions",
    header: "Act",
    width: "13rem",
    cell: (row) => (
      <ApprovalActions kind={row.kind} id={row.id} who={row.who} amount={row.amount} />
    ),
  },
];

/**
 * Classes the tutor started late, for the payouts in the queue. No pay is
 * changed automatically; the approver sees the flag and decides. Empty before
 * phase14 (the column does not exist yet).
 */
async function lateStartSessions(
  payouts: Array<{ tutorId: string; periodStart: Date; periodEnd: Date }>,
): Promise<LateStart[]> {
  if (payouts.length === 0) return [];
  const from = new Date(Math.min(...payouts.map((p) => p.periodStart.getTime())));
  const to = new Date(Math.max(...payouts.map((p) => p.periodEnd.getTime())));
  return prisma.teachingSession
    .findMany({
      where: {
        tutorId: { in: [...new Set(payouts.map((p) => p.tutorId))] },
        scheduledAt: { gte: from, lte: to },
        lateStartMinutes: { gt: 0 },
      },
      select: { tutorId: true, scheduledAt: true, lateStartMinutes: true },
      take: 1000,
    })
    .then((rows) => rows.map((row) => ({ ...row, lateStartMinutes: row.lateStartMinutes ?? 0 })))
    .catch(onlyMissingColumn);
}

function onlyMissingColumn(error: unknown): never[] {
  if (isMissingColumnError(error)) return [];
  throw error;
}

export default async function AdminApprovalsPage() {
  // money.approve, not money.view: this page's whole purpose is taking the
  // decision. Somebody who may only read money has the payouts and payments
  // ledgers, which show the same rows without offering to act on them.
  await requireCapability("money.approve");

  let rows: QueueRow[] = [];
  let pendingNet = round(toMoney(0));
  let pendingCurrency = "INR";
  let mixedCurrencies = false;
  let loadError: string | null = null;

  try {
    const [refunds, payouts] = await Promise.all([
      prisma.refund.findMany({
        where: { status: "requested" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 100,
        select: {
          id: true,
          amount: true,
          currency: true,
          reason: true,
          createdAt: true,
          payment: { select: { customerName: true, orderId: true } },
          // Named columns: a StaffMember's User row carries passwordHash.
          requestedBy: { select: { user: { select: { username: true } } } },
        },
      }),
      prisma.payout.findMany({
        where: { status: "draft" },
        orderBy: [{ periodEnd: "asc" }, { id: "asc" }],
        take: 100,
        select: {
          id: true,
          netAmount: true,
          currency: true,
          sessionCount: true,
          periodStart: true,
          periodEnd: true,
          createdAt: true,
          tutorId: true,
          tutor: { select: { displayName: true } },
        },
      }),
    ]);

    // Phase14 reads, each on its own so an unmigrated database loses only the flag.
    const studentAsked = new Set(
      (
        await prisma.refund
          .findMany({ where: { id: { in: refunds.map((r) => r.id) }, source: "student" }, select: { id: true } })
          .catch(onlyMissingColumn)
      ).map((r) => r.id),
    );
    const lateStarts = await lateStartSessions(payouts);

    const day = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

    rows = [
      ...refunds.map((refund) => ({
        key: `refund:${refund.id}`,
        kind: "refund" as const,
        id: refund.id,
        what: "Refund",
        who: refund.payment?.customerName ?? "Unknown payer",
        amount: formatMoney(toMoney(refund.amount), refund.currency),
        detail: refund.reason,
        asked: refund.requestedBy?.user.username ?? (studentAsked.has(refund.id) ? "The family (self-serve)" : "—"),
        waitingSince: refund.createdAt,
      })),
      ...payouts.map((payout) => ({
        key: `payout:${payout.id}`,
        kind: "payout" as const,
        id: payout.id,
        what: "Payout",
        who: payout.tutor?.displayName ?? "Unknown tutor",
        amount: formatMoney(toMoney(payout.netAmount), payout.currency),
        detail: `${day.format(payout.periodStart)} → ${day.format(payout.periodEnd)} · ${payout.sessionCount} session(s)${lateStartNote(
          lateStartsFor(payout, lateStarts),
        )}`,
        asked: "Payout run",
        waitingSince: payout.createdAt,
      })),
    ].sort((a, b) => a.waitingSince.getTime() - b.waitingSince.getTime() || a.key.localeCompare(b.key));

    // Decimal addition. The total on this page has to agree with the rows under
    // it, and `+` over rupees drifts by fractions of a paisa per row.
    //
    // One currency only, and named: this total used to add every refund and
    // payout together and print the sum as rupees whatever the rows were in, so
    // a queue holding one dollar refund reported a figure that is not money in
    // any currency.
    const waiting = [
      ...refunds.map((refund) => ({ currency: refund.currency, amount: toMoney(refund.amount) })),
      ...payouts.map((payout) => ({ currency: payout.currency, amount: toMoney(payout.netAmount) })),
    ];
    pendingCurrency = waiting[0]?.currency ?? "INR";
    mixedCurrencies = new Set(waiting.map((entry) => entry.currency)).size > 1;
    pendingNet = round(
      add(...waiting.filter((entry) => entry.currency === pendingCurrency).map((entry) => entry.amount)),
    );
  } catch (caught) {
    loadError = isMissingTableError(caught)
      ? "The approvals queue is not available on this environment yet — the Phase 5 migration has not been run."
      : caught instanceof Error
        ? caught.message
        : "Could not load the approvals queue.";
  }

  const refundCount = rows.filter((row) => row.kind === "refund").length;
  const payoutCount = rows.filter((row) => row.kind === "payout").length;
  const oldest = rows[0]?.waitingSince ?? null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Money"
        title="Approvals"
        description="Every money decision waiting on a person. Each one takes a typed reason and an explicit confirm, and the reason is written onto the audit row in the same transaction as the decision."
      />

      <MetricRail
        metrics={[
          { label: "Waiting", value: rows.length },
          { label: "Refunds", value: refundCount },
          { label: "Payouts", value: payoutCount },
          {
            label: mixedCurrencies ? `Value held up (${pendingCurrency})` : "Value held up",
            value: formatMoney(pendingNet, pendingCurrency),
          },
          {
            label: "Oldest",
            value: oldest ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(oldest) : "—",
          },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Approvals unavailable" detail={loadError} />
      ) : (
        <Section
          label="Waiting on a decision"
          actions={
            rows.length === 0 ? <StatusDot tone="ok" label="Nothing waiting" /> : <StatusDot tone="warn" label="Needs a decision" />
          }
        >
          <Ledger
            caption="Money decisions awaiting approval"
            columns={COLUMNS}
            rows={rows}
            getRowKey={(row) => row.key}
            getRowState={() => "attention"}
            empty={{
              title: "Nothing waiting",
              detail:
                "No refund requests and no draft payout statements. This is the state the queue should be in most of the time.",
            }}
          />
        </Section>
      )}
    </AdminShell>
  );
}

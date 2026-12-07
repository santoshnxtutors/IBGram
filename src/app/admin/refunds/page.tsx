import Link from "next/link";

import { formatMoney } from "@/lib/money/decimal";
import { AdminShell } from "../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminMetricCard, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, getStaffContext, requireCapability } from "../_lib/access";
import { listRefunds, remainingRefundable, studentSide, type RefundRow } from "../_lib/payments";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { Timestamp } from "../_ui/marks";
import { RefundRowActions } from "./RefundsClient";

export const dynamic = "force-dynamic";

/**
 * The refunds desk: request → approve → gateway → settle, every step visible.
 *
 * Why a desk of its own rather than a drawer on the payments ledger: an
 * approval queue only works if somebody can open ONE screen and see everything
 * waiting on a decision. A refund buried in the row of the payment it belongs
 * to is a refund that waits until a customer chases it.
 *
 * Read on `money.view`; every decision needs `money.approve` AND a typed
 * reason, and a requester cannot approve their own — enforced in
 * `_lib/payment-actions.ts`, not here.
 */

const STATUS_STYLE: Record<string, string> = {
  requested: "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]",
  approved: "bg-[var(--ac-azure-50)] text-[var(--ac-azure-600)]",
  processing: "bg-[var(--ac-azure-50)] text-[var(--ac-azure-600)]",
  settled: "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]",
  declined: "bg-[var(--ac-surface-2)] text-[var(--ac-ink-2)]",
  failed: "bg-[var(--ac-danger-50)] text-[var(--ac-danger)]",
};

const UNKNOWN_STATUS_STYLE = "bg-[var(--ac-surface-2)] text-[var(--ac-ink-2)]";

/**
 * `Refund.status` is a free-text column, so this is `Object.hasOwn` and not a
 * bare index with a `??`: `STATUS_STYLE["constructor"]` is a function off the
 * prototype, which is truthy, and it would land in a className.
 */
function statusStyle(status: string): string {
  return Object.hasOwn(STATUS_STYLE, status) ? STATUS_STYLE[status]! : UNKNOWN_STATUS_STYLE;
}

type Bucket = {
  key: string;
  label: string;
  tone: "amber" | "sky" | "emerald" | "slate";
  statuses: readonly string[];
};

const CARDS: readonly Bucket[] = [
  { key: "requested", label: "Waiting for approval", tone: "amber", statuses: ["requested"] },
  { key: "approved", label: "Approved, not settled", tone: "sky", statuses: ["approved", "processing", "failed"] },
  { key: "settled", label: "Settled", tone: "emerald", statuses: ["settled"] },
  { key: "declined", label: "Declined", tone: "slate", statuses: ["declined"] },
];

/** A staff member's name, without a blanket select on User. */
function staffName(
  member: { user: { username: string; firstName: string | null; lastName: string | null } } | null,
): string {
  if (!member) return "—";
  const name = [member.user.firstName, member.user.lastName].filter(Boolean).join(" ").trim();
  return name || member.user.username;
}

/** Staff requester, or the student who asked from their payments page. */
function requesterName(refund: RefundRow): string {
  if (refund.requestedBy) return staffName(refund.requestedBy);
  const user = refund.requestedByUser;
  if (!user) return "—";
  return [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username;
}

function columns(myStaffId: string | null, mayApprove: boolean): Array<LedgerColumn<RefundRow>> {
  return [
    {
      key: "asked",
      header: "Asked",
      primary: true,
      cell: (refund) => <Timestamp value={refund.createdAt} />,
    },
    {
      key: "payment",
      header: "Payment",
      cell: (refund) => (
        <>
          <Link
            href={`/admin/payments/${refund.payment.orderId}/`}
            className="font-semibold text-[var(--ac-azure-600)] hover:underline"
          >
            {refund.payment.orderId}
          </Link>
          <p className="text-xs text-[var(--ac-ink-2)]">
            of {formatMoney(refund.payment.amount, refund.payment.currency)}
            {" · "}
            {formatMoney(remainingRefundable(refund.payment.amount, refund.payment.refunds), refund.payment.currency)} left
          </p>
          {!refund.payment.gatewayPaymentId && (
            // Says it up front: this one cannot be reversed through Razorpay,
            // so settling it needs a bank reference from whoever sends it.
            <p className="text-xs text-[var(--ac-ink-3)]">Off-platform — refund by hand</p>
          )}
        </>
      ),
    },
    {
      key: "person",
      header: "Paid by",
      cell: (refund) => {
        const side = studentSide(refund.payment);
        return (
          <>
            <p className="font-semibold text-[var(--ac-ink)]">{side.name}</p>
            {side.detail && <p className="text-xs text-[var(--ac-ink-2)]">{side.detail}</p>}
            {!side.linked && <p className="text-xs text-[var(--ac-ink-3)]">Not linked to an account</p>}
          </>
        );
      },
    },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      cell: (refund) => (
        <span className="ac-num tabular-nums font-semibold text-[var(--ac-ink)]">
          {formatMoney(refund.amount, refund.currency)}
        </span>
      ),
    },
    {
      key: "reason",
      header: "Reason",
      cell: (refund) => (
        <>
          <p>{refund.reason}</p>
          {refund.declineReason && <p className="text-xs text-[var(--ac-ink-2)]">Declined: {refund.declineReason}</p>}
          {refund.failureReason && <p className="text-xs text-[var(--ac-danger)]">{refund.failureReason}</p>}
        </>
      ),
    },
    {
      key: "who",
      header: "Asked by / approved by",
      cell: (refund) => (
        <>
          <p>{requesterName(refund)}</p>
          {refund.source === "student" && (
            <p className="text-xs font-semibold text-[var(--ac-warn)]">Requested by the family from their account</p>
          )}
          <p className="text-xs text-[var(--ac-ink-2)]">
            {refund.approvedBy ? staffName(refund.approvedBy) : "Not approved yet"}
          </p>
        </>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (refund) => (
        <>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${statusStyle(refund.status)}`}>
            {refund.status}
          </span>
          {refund.gatewayRefundId && (
            <p className="break-all text-xs text-[var(--ac-ink-3)]">{refund.gatewayRefundId}</p>
          )}
        </>
      ),
    },
    {
      key: "actions",
      header: "Decision",
      cell: (refund) => (
        <RefundRowActions
          refundId={refund.id}
          status={refund.status}
          amountLabel={formatMoney(refund.amount, refund.currency)}
          orderId={refund.payment.orderId}
          mine={myStaffId !== null && refund.requestedById === myStaffId}
          mayApprove={mayApprove}
          hasGatewayPayment={Boolean(refund.payment.gatewayPaymentId)}
        />
      ),
    },
  ];
}

export default async function AdminRefundsPage({
  searchParams,
}: {
  searchParams: Promise<{ bucket?: string | string[] }>;
}) {
  await requireCapability("money.view");

  const { bucket } = await searchParams;
  const active = CARDS.find((card) => card.key === bucket);

  const [{ rows, error }, ctx, mayApprove] = await Promise.all([
    listRefunds(),
    getStaffContext(),
    can("money.approve"),
  ]);

  const shown = active ? rows.filter((refund) => active.statuses.includes(refund.status)) : rows;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Billing"
        title="Refunds"
        description="Request, approve, settle. Every step is logged with a typed reason, and nobody approves a refund they asked for themselves."
      />

      <div className="mb-5 grid gap-4 md:grid-cols-4">
        {CARDS.map((card) => (
          <Link
            key={card.key}
            href={active?.key === card.key ? "/admin/refunds/" : `/admin/refunds/?bucket=${card.key}`}
            aria-current={active?.key === card.key ? "true" : undefined}
            className={`block rounded-xl transition hover:opacity-90 ${
              active?.key === card.key ? "ring-2 ring-[var(--ac-azure-500)]" : ""
            }`}
          >
            <AdminMetricCard
              label={card.label}
              value={rows.filter((refund) => card.statuses.includes(refund.status)).length}
              tone={card.tone}
            />
          </Link>
        ))}
      </div>

      <AdminCard>
        {error ? (
          <AdminEmptyState title="Refunds could not be read" detail={error} />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--ac-ink-2)]">
              <p>
                {active ? `Showing: ${active.label}` : "Showing every refund"}
                {active && (
                  <Link href="/admin/refunds/" className="ml-3 font-semibold text-[var(--ac-ok)] hover:underline">
                    Show all
                  </Link>
                )}
                <Link href="/admin/payments/" className="ml-3 font-semibold text-[var(--ac-azure-600)] hover:underline">
                  Payments ledger
                </Link>
              </p>
              {!mayApprove && (
                <p className="text-xs text-[var(--ac-ink-3)]">
                  You can see this queue but not decide on it — that needs &ldquo;Approve money&rdquo;.
                </p>
              )}
            </div>

            <Ledger
              caption="Refunds, newest first — when it was asked for, the payment, who paid, the amount, the reason, who asked and approved, and its status"
              columns={columns(ctx?.staffId ?? null, mayApprove)}
              rows={shown}
              getRowKey={(refund) => refund.id}
              empty={{
                title: active ? `Nothing ${active.label.toLowerCase()}` : "No refunds yet",
                detail: active
                  ? "Use Show all above to see every refund."
                  : "Start one from a paid row on the payments ledger. It lands here for somebody else to approve.",
              }}
            />
          </>
        )}
      </AdminCard>
    </AdminShell>
  );
}

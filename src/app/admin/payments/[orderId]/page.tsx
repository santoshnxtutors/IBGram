import Link from "next/link";
import { Invoice } from "@/components/payment/Invoice";
import { InvoiceDownloadButton } from "@/components/payment/InvoiceDownloadButton";
import { ORDER_ID_RE } from "@/lib/razorpay";
import { orLegacy } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { formatMoney, toMoney } from "@/lib/money/decimal";
import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireAdminSession } from "../../_lib/admin-auth";
import { can, requireCapability } from "../../_lib/access";
import { paymentTrail } from "../../_lib/payments";
import { GatewaySyncButton } from "../PaymentsDesk";

export const dynamic = "force-dynamic";

const tab = "inline-flex h-10 items-center rounded-lg border px-4 text-sm font-semibold transition";
const tabIdle = "border-[var(--ac-line)] text-[var(--ac-ink-2)] hover:bg-[var(--ac-azure-50)]";
const tabActive = "border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] text-[var(--ac-ok)]";

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * A rendered invoice carries the customer's name, email and phone. It used to call requireAdminSession() — authentication, not authorisation.
 */
export default async function AdminInvoicePage({ params, searchParams }: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ copy?: string | string[] }>;
}) {
  await requireCapability("money.view");

  await requireAdminSession();
  const { orderId } = await params;
  const copy = (await searchParams).copy === "owner" ? "owner" : "user";

  /**
   * A read. It used to be `syncPayment(orderId)`.
   *
   * That call asked Razorpay for the payment and then WROTE the row — and,
   * since Phase 5, posted its ledger group — from inside a GET render gated on
   * `money.view`. Next prefetches a link on hover, so an operator who never
   * opened the page could set it off, every refresh did it again, and nothing
   * recorded who caused the change because nobody had decided anything.
   *
   * Re-checking the gateway is now the button at the top of the page:
   * `payments.record`, with an audit row. See `syncPaymentAction`.
   */
  const payment = ORDER_ID_RE.test(orderId)
    ? await orLegacy(
        () => prisma.payment.findUnique({ where: { orderId } }),
        // Before phase14 there is no `sessionId` column; a bare read would 500.
        async () => {
          const row = await prisma.payment.findUnique({ where: { orderId }, omit: { sessionId: true } });
          return row ? { ...row, sessionId: null } : null;
        },
      ).catch(() => null)
    : null;
  const bought = payment
    ? await Promise.all([
        prisma.tuitionPackage
          .findMany({ where: { paymentId: payment.id }, select: { id: true, subject: true, sessionsTotal: true, sessionsUsed: true, status: true } })
          .catch(() => []),
        payment.sessionId
          ? prisma.teachingSession
              .findUnique({ where: { id: payment.sessionId }, select: { id: true, subject: true, scheduledAt: true, status: true } })
              .catch(() => null)
          : Promise.resolve(null),
      ])
    : null;
  const mayRecord = await can("payments.record");
  const base = `/admin/payments/${orderId}/`;

  /**
   * The event trail.
   *
   * An invoice says what we think happened; the trail is the evidence. The
   * gateway reference, the refunds, the ledger group and the audit rows are the
   * four things somebody needs when a parent disputes a charge months later,
   * and before Phase 5 none of them were on the same screen.
   */
  const refunds = payment
    ? await prisma.refund
        .findMany({
          where: { paymentId: payment.id },
          orderBy: [{ createdAt: "desc" }],
          select: {
            id: true,
            amount: true,
            currency: true,
            status: true,
            reason: true,
            gatewayRefundId: true,
            failureReason: true,
            createdAt: true,
            settledAt: true,
          },
        })
        .catch(() => [])
    : [];
  const trail = payment
    ? await paymentTrail(
        payment.id,
        payment.orderId,
        refunds.map((refund) => refund.id),
      )
    : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Billing"
        title={payment?.status === "paid" ? (copy === "owner" ? "Owner invoice" : "User invoice") : "Payment status"}
        description={`Order ${orderId}`}
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Link href="/admin/payments/?status=all" className={`${tab} ${tabIdle}`}>All payments</Link>
        {payment?.status === "paid" && (
          <>
            <Link href={`${base}?copy=user`} className={`${tab} ${copy === "user" ? tabActive : tabIdle}`}>User invoice</Link>
            <Link href={`${base}?copy=owner`} className={`${tab} ${copy === "owner" ? tabActive : tabIdle}`}>Owner invoice</Link>
            <InvoiceDownloadButton fileName={`IBGram-${copy === "owner" ? "Owner" : "User"}-Invoice-${orderId}`} />
          </>
        )}
        {/* Rendered for every status, not only unpaid: the reason to re-check
            is usually that the row and the gateway disagree, and "paid" is one
            of the states they can disagree about. */}
        <GatewaySyncButton orderId={orderId} mayRecord={mayRecord} />
      </div>

      {payment?.status === "paid" ? (
        <div className="mx-auto max-w-3xl">
          <Invoice payment={payment} copy={copy} />
        </div>
      ) : (
        <AdminCard>
          <AdminEmptyState
            title={payment ? `Payment ${payment.status}` : "Payment not found"}
            detail={
              payment
                ? "Status was just re-checked with Razorpay. The invoice becomes available once the payment is paid."
                : "No payment exists with this order ID."
            }
          />
        </AdminCard>
      )}

      {payment && (
        <div className="mx-auto mt-5 max-w-3xl space-y-4">
          <AdminCard>
            <h2 className="ac-section mb-3">Gateway</h2>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <Fact label="Order" value={payment.orderId} />
              <Fact label="Gateway payment" value={payment.gatewayPaymentId ?? "None — never went through Razorpay"} />
              <Fact label="Method" value={payment.paymentMethod?.replace(/_/g, " ") ?? "Not recorded"} />
              <Fact label="Bank reference" value={payment.bankReference ?? "Not recorded"} />
              <Fact label="Paid at" value={payment.paidAt ? payment.paidAt.toISOString() : "Not paid"} />
              <Fact label="Amount" value={formatMoney(payment.amount, payment.currency)} />
            </dl>
          </AdminCard>

          <AdminCard>
            <h2 className="ac-section mb-3">What it paid for</h2>
            {bought && (bought[0].length > 0 || bought[1]) ? (
              <ul className="space-y-2 text-sm">
                {bought[0].map((pkg) => (
                  <li key={pkg.id}>
                    <Link href={`/admin/packages/?focus=${pkg.id}`} className="font-semibold text-[var(--ac-azure-600)] hover:underline">
                      Package: {pkg.subject}
                    </Link>{" "}
                    <span className="text-[var(--ac-ink-2)]">
                      · {pkg.sessionsUsed} of {pkg.sessionsTotal} used · {pkg.status}
                    </span>
                  </li>
                ))}
                {bought[1] && (
                  <li>
                    <Link href={`/admin/sessions/${bought[1].id}`} className="font-semibold text-[var(--ac-azure-600)] hover:underline">
                      Class: {bought[1].subject}
                    </Link>{" "}
                    <span className="text-[var(--ac-ink-2)]">
                      · {bought[1].scheduledAt.toISOString().slice(0, 16).replace("T", " ")} UTC · {bought[1].status}
                    </span>
                  </li>
                )}
              </ul>
            ) : (
              <p className="text-sm text-[var(--ac-ink-3)]">Not linked to a package or a class.</p>
            )}
          </AdminCard>

          <AdminCard>
            <h2 className="ac-section mb-3">Refunds</h2>
            {refunds.length === 0 ? (
              <p className="text-sm text-[var(--ac-ink-3)]">None requested on this payment.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {refunds.map((refund) => (
                  <li key={refund.id} className="border-t pt-2 first:border-t-0 first:pt-0" style={{ borderColor: "var(--ac-line)" }}>
                    <p className="font-semibold text-[var(--ac-ink)]">
                      {formatMoney(refund.amount, refund.currency)} — {refund.status}
                      {refund.gatewayRefundId && ` · ${refund.gatewayRefundId}`}
                    </p>
                    <p className="text-xs text-[var(--ac-ink-2)]">{refund.reason}</p>
                    {refund.failureReason && (
                      <p className="text-xs text-[var(--ac-danger)]">{refund.failureReason}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </AdminCard>

          <AdminCard>
            <h2 className="ac-section mb-3">Ledger</h2>
            {trail?.error ? (
              <p className="text-sm text-[var(--ac-ink-3)]">{trail.error}</p>
            ) : trail && trail.entries.length > 0 ? (
              <ul className="space-y-1 text-sm">
                {trail.entries.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap justify-between gap-2">
                    <span className="text-[var(--ac-ink-2)]">
                      {entry.account.replace(/_/g, " ")}
                      {entry.note && <span className="text-[var(--ac-ink-3)]"> — {entry.note}</span>}
                    </span>
                    <span className="ac-num tabular-nums font-semibold text-[var(--ac-ink)]">
                      {toMoney(entry.debit).isZero()
                        ? `credit ${formatMoney(entry.credit, entry.currency)}`
                        : `debit ${formatMoney(entry.debit, entry.currency)}`}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--ac-ink-3)]">
                No ledger entries. Payments taken before Phase 5 have none — the money is real, the
                double-entry record starts at the migration.
              </p>
            )}
          </AdminCard>

          <AdminCard>
            <h2 className="ac-section mb-3">What was done, and by whom</h2>
            {trail && trail.audit.length > 0 ? (
              <ul className="space-y-2 text-sm">
                {trail.audit.map((row) => {
                  const meta = (row.metadata ?? {}) as Record<string, unknown>;
                  // `Object.hasOwn`, because these keys come from a Json column.
                  const actor = Object.hasOwn(meta, "actorUsername") ? String(meta.actorUsername) : "unknown";
                  const reason = Object.hasOwn(meta, "reason") && meta.reason ? String(meta.reason) : null;
                  return (
                    <li key={row.id} className="border-t pt-2 first:border-t-0 first:pt-0" style={{ borderColor: "var(--ac-line)" }}>
                      <p className="font-semibold text-[var(--ac-ink)]">
                        {row.action} · {actor} · {row.createdAt.toISOString()}
                      </p>
                      {reason && <p className="text-xs text-[var(--ac-ink-2)]">{reason}</p>}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-[var(--ac-ink-3)]">Nothing recorded against this payment in the audit log.</p>
            )}
          </AdminCard>
        </div>
      )}
    </AdminShell>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-[var(--ac-ink-2)]">{label}</dt>
      <dd className="break-all text-[var(--ac-ink)]">{value}</dd>
    </div>
  );
}

import Image from "next/image";
import type { Payment } from "@prisma/client";
import { CONTACT } from "@/lib/contact";
import { formatDateTime, formatMoney, formatPaymentMethod } from "@/lib/payment-options";

// Print only the invoice: hide everything that is not the invoice or one of its ancestors.
const PRINT_CSS = `@media print {
  @page { size: A4; margin: 12mm; }
  body :not(#invoice):not(#invoice *):not(:has(#invoice)) { display: none !important; }
  #invoice { box-shadow: none !important; border: 0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

const caption = "text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500";

/** A label on the left, its value on the right, the same widths on every row. */
function Row({ term, value, mono }: { term: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-4 border-b border-slate-100 py-2 text-sm last:border-b-0">
      <dt className="w-32 shrink-0 text-slate-500">{term}</dt>
      <dd className={`min-w-0 flex-1 break-all font-medium text-slate-900 ${mono ? "font-mono text-[13px]" : ""}`}>{value}</dd>
    </div>
  );
}

/**
 * IB Gram invoice. Clean white sheet with one brand accent: who and what at the
 * top, the amount as the hero, then the order facts, the line item and the total.
 * "user" is the customer's full invoice; "owner" is IB Gram's short internal record.
 */
export function Invoice({ payment, copy = "user" }: { payment: Payment; copy?: "user" | "owner" }) {
  const owner = copy === "owner";
  const amount = formatMoney(Number(payment.amount), payment.currency);
  const date = formatDateTime(payment.paidAt ?? payment.createdAt);
  const method = formatPaymentMethod(payment.paymentMethod);

  const facts = [
    ["Invoice no.", payment.orderId, true],
    ["Invoice date", date, false],
    ["Payment method", method, false],
    ["Transaction ID", payment.gatewayPaymentId, true],
    ["Bank reference", payment.bankReference, true],
  ].filter((row): row is [string, string, boolean] => Boolean(row[1]));

  return (
    <>
      <style>{PRINT_CSS}</style>
      <article
        id="invoice"
        className="mx-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-sm"
      >
        <div className="h-1.5 bg-[#1c47a8]" />

        <header className="flex flex-wrap items-center justify-between gap-4 px-6 pb-5 pt-6 sm:px-10">
          <div className="flex items-center gap-3">
            <Image src="/images/logo.png" alt="IB Gram logo" width={48} height={48} loading="eager" className="size-12 rounded-lg" />
            <div className="leading-tight">
              <p className="text-lg font-bold tracking-tight text-[#13254a]">IB Gram</p>
              <p className="text-xs text-slate-500">IB &amp; IGCSE online tutoring</p>
            </div>
          </div>
          <div className="text-right leading-tight">
            <p className="text-2xl font-bold tracking-tight text-[#13254a]">{owner ? "Invoice · Owner copy" : "Tax invoice"}</p>
            <p className="mt-1 text-xs text-slate-500">{date}</p>
          </div>
        </header>

        {owner ? (
          <div className="space-y-5 px-6 pb-6 sm:px-10">
            <dl>
              <Row term="Invoice no." value={payment.orderId} mono />
              <Row term="Invoice date" value={date} />
              <Row term="Customer" value={payment.customerName} />
            </dl>
            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-5 py-4">
              <span className="text-sm font-medium text-slate-600">Amount paid</span>
              <span className="whitespace-nowrap text-2xl font-bold tabular-nums text-[#13254a]">{amount}</span>
            </div>
          </div>
        ) : (
          <div className="space-y-8 px-6 pb-8 sm:px-10">
            {/* The amount first: it is what the reader came for. */}
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#eef3fc] px-5 py-4">
              <div>
                <p className={caption}>Amount paid</p>
                <p className="mt-1 whitespace-nowrap text-3xl font-bold tabular-nums tracking-tight text-[#13254a]">{amount}</p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wide text-white">
                <span aria-hidden className="size-1.5 rounded-full bg-white" />
                Paid
              </span>
            </section>

            {/* Billed to / sold by: two equal columns. */}
            <section className="grid gap-6 sm:grid-cols-2">
              <div>
                <p className={caption}>Billed to</p>
                <p className="mt-2 font-semibold">{payment.customerName}</p>
                <p className="mt-0.5 break-all text-sm text-slate-600">{payment.customerEmail}</p>
                {payment.customerPhone && <p className="text-sm text-slate-600">{payment.customerPhone}</p>}
              </div>
              <div>
                <p className={caption}>Sold by</p>
                <p className="mt-2 font-semibold">IB Gram</p>
                <p className="mt-0.5 text-sm text-slate-600">
                  {CONTACT.addressLine1}, {CONTACT.addressLine2}
                </p>
                <p className="text-sm text-slate-600">
                  {CONTACT.addressCity}, {CONTACT.addressState} {CONTACT.addressPostal}
                </p>
                <p className="break-all text-sm text-slate-600">{CONTACT.email}</p>
              </div>
            </section>

            {/* Order facts. */}
            <section>
              <p className={`${caption} mb-1`}>Payment details</p>
              <dl className="rounded-xl border border-slate-200 px-4">
                {facts.map(([term, value, mono]) => (
                  <Row key={term} term={term} value={value} mono={mono} />
                ))}
              </dl>
            </section>

            {/* The line item. */}
            <section>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b-2 border-[#13254a]">
                    <th className={`${caption} py-2 text-left font-semibold`}>Description</th>
                    <th className={`${caption} w-40 py-2 text-right font-semibold`}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-slate-200 align-top">
                    <td className="py-4 pr-4">
                      <p className="font-semibold">{payment.note || "IB / IGCSE tutoring services"}</p>
                      {payment.tutorName && <p className="mt-1 text-xs text-slate-500">Tutor: {payment.tutorName}</p>}
                    </td>
                    <td className="whitespace-nowrap py-4 text-right font-semibold tabular-nums">{amount}</td>
                  </tr>
                </tbody>
              </table>

              <div className="ml-auto mt-4 w-full max-w-xs space-y-2 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{amount}</span>
                </div>
                <div className="flex items-baseline justify-between rounded-lg bg-[#13254a] px-4 py-3 text-white">
                  <span className="font-semibold">Total paid</span>
                  <span className="whitespace-nowrap text-lg font-bold tabular-nums">{amount}</span>
                </div>
              </div>
            </section>

            <p className="text-center text-sm font-bold text-slate-500">Thank you for learning with IB Gram. We are here whenever you need us.</p>
          </div>
        )}

        <footer className="border-t border-slate-200 bg-slate-50 px-6 py-4 text-center text-xs text-slate-500 sm:px-10">
          {owner ? (
            "IB Gram internal copy. Computer-generated invoice."
          ) : (
            <>
              Computer-generated invoice, no signature needed. Questions? {CONTACT.email} ·{" "}
              <span className="whitespace-nowrap">{CONTACT.phoneDisplay}</span>
            </>
          )}
        </footer>
      </article>
    </>
  );
}

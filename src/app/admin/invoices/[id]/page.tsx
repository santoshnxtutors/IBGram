import { notFound } from "next/navigation";

import { prisma } from "@/lib/db";
import { formatMoney, toMoney } from "@/lib/money/decimal";
import { invoiceTotal } from "@/lib/packages/invoice";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../../_lib/access";
import { offlinePaymentChoices } from "../../_lib/invoice-actions";
import { Ref } from "../../_ui/marks";
import { InvoiceRowActions, PrintButton } from "../InvoiceActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Invoice | IB Gram Admin" };

/**
 * One invoice, printable.
 *
 * **There is no PDF library in this repo.** `package.json` carries no pdfkit,
 * no puppeteer and no headless Chrome — the only Playwright here is the e2e
 * dev dependency, which is not a rendering service and is not available in
 * production. So rather than adding a heavyweight dependency unasked, this is
 * a clean printable view: the browser's own "Print → Save as PDF" produces the
 * file, which is what every accounting package on a laptop does anyway.
 *
 * The print rules below hide the console chrome rather than restyling it. They
 * are scoped to this page's own `<style>` element, so nothing about the rest of
 * the admin changes, and `visibility` rather than `display` is used on the
 * ancestors because hiding a parent with `display: none` would take the sheet
 * down with it.
 *
 * The spec also asks for invoices to be EMAILED and downloadable by the
 * student and the tutor. Neither is here, deliberately: email is Phase 6, this
 * environment has an SES sandbox history and a volume guard, and a module that
 * silently started sending would be the wrong thing to discover in production.
 */

const PRINT_RULES = `
@media print {
  body { background: #fff !important; }
  body * { visibility: hidden !important; }
  .invoice-sheet, .invoice-sheet * { visibility: visible !important; }
  .invoice-sheet {
    position: absolute !important;
    left: 0; top: 0; width: 100%;
    margin: 0 !important; padding: 0 !important;
    border: 0 !important; box-shadow: none !important; background: #fff !important;
  }
  .invoice-noprint { display: none !important; }
}
`;

/**
 * An absolute date in IST, formatted identically on the server and in the
 * browser. `Timestamp` renders "3 days ago", which is the wrong thing to print
 * on a document somebody files.
 */
function onDate(value: Date | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(value);
}

function personName(
  person: { firstName: string | null; lastName: string | null; username: string } | null,
): string | null {
  if (!person) return null;
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.username;
}

const LABEL: React.CSSProperties = {
  fontSize: "var(--ac-text-xs)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  color: "var(--ac-ink-3)",
};

const ROW: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: "16px",
  padding: "6px 0",
};

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("money.view");

  const { id } = await params;
  const canWrite = await can("payments.record");

  let invoice: Awaited<ReturnType<typeof loadInvoice>> = null;
  let loadError: string | null = null;

  try {
    invoice = await loadInvoice(id);
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The invoice tables are not available on this environment yet. Apply the Phase 5 migration."
      : error instanceof Error
        ? error.message
        : "Could not load this invoice.";
  }

  if (loadError) {
    return (
      <AdminShell>
        <AdminEmptyState title="Invoice unavailable" detail={loadError} />
      </AdminShell>
    );
  }
  if (!invoice) notFound();

  const net = toMoney(invoice.amount);
  const tax = toMoney(invoice.tax);
  const total = invoiceTotal(net, tax);
  const addressee = personName(invoice.student) ?? invoice.tutor?.displayName ?? "Not addressed";
  const packageLabel = invoice.package
    ? `${invoice.package.sessionsTotal} sessions${invoice.package.subject ? ` · ${invoice.package.subject}` : ""}`
    : null;
  // Settled by its package sale, never by a recorded payment (`markInvoicePaidOfflineAction`).
  const forPackage = invoice.kind === "package" || invoice.package !== null;

  // What Mark paid (offline) can choose from. A failure costs the picker, not the page.
  const payments =
    canWrite && invoice.status === "issued" && !forPackage
      ? await offlinePaymentChoices(id).catch((error: unknown) => {
          console.error(`[invoices] recorded payments for ${id} could not be loaded:`, error);
          return undefined;
        })
      : undefined;

  return (
    <AdminShell>
      <style>{PRINT_RULES}</style>

      <div className="invoice-noprint">
        <AdminPageHeader
          eyebrow="Money"
          title={`Invoice ${invoice.number}`}
          description={`${invoice.status} · ${invoice.kind} · raised ${onDate(invoice.issuedAt)}. Print this page, or save it as a PDF — there is no PDF service in this repo and none was added for it.`}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "16px" }}>
          <PrintButton />
          {canWrite && (
            <InvoiceRowActions
              invoiceId={invoice.id}
              number={invoice.number}
              status={invoice.status}
              payments={payments}
              packageSale={forPackage ? packageLabel : undefined}
            />
          )}
        </div>
      </div>

      <article
        className="invoice-sheet"
        style={{
          maxWidth: "46rem",
          padding: "28px",
          borderRadius: "var(--ac-radius)",
          border: "1px solid var(--ac-line)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink-1)",
        }}
      >
        <header style={{ display: "flex", justifyContent: "space-between", gap: "24px", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: "var(--ac-text-lg)", fontWeight: 700 }}>IB Gram</div>
            <div style={LABEL}>IB &amp; IGCSE tuition</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={LABEL}>Invoice</div>
            <div style={{ fontWeight: 700 }}>
              <Ref value={invoice.number} />
            </div>
            <div style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
              {invoice.status.toUpperCase()}
            </div>
          </div>
        </header>

        <hr style={{ margin: "20px 0", border: 0, borderTop: "1px solid var(--ac-line)" }} />

        <section
          style={{ display: "grid", gap: "16px", gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))" }}
        >
          <div>
            <div style={LABEL}>Billed to</div>
            <div style={{ fontWeight: 600 }}>{addressee}</div>
            {invoice.student && invoice.tutor && (
              <div style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Tutor: {invoice.tutor.displayName}
              </div>
            )}
          </div>
          <div>
            <div style={LABEL}>Issued</div>
            <div>{onDate(invoice.issuedAt)}</div>
          </div>
          <div>
            <div style={LABEL}>Due</div>
            <div>{onDate(invoice.dueAt)}</div>
          </div>
          <div>
            <div style={LABEL}>Paid</div>
            <div>{onDate(invoice.paidAt)}</div>
          </div>
        </section>

        <hr style={{ margin: "20px 0", border: 0, borderTop: "1px solid var(--ac-line)" }} />

        <section>
          <div style={LABEL}>What this is for</div>
          <div style={{ ...ROW, borderBottom: "1px solid var(--ac-line)" }}>
            <span>
              {invoice.kind === "resource"
                ? (invoice.notes ?? "IBGram Resources")
                : `${packageLabel ?? `${invoice.kind} charge`}${invoice.notes ? ` — ${invoice.notes}` : ""}`}
            </span>
            <span className="ac-num tabular-nums">{formatMoney(net, invoice.currency)}</span>
          </div>
          <div style={ROW}>
            <span>Tax</span>
            <span className="ac-num tabular-nums">{formatMoney(tax, invoice.currency)}</span>
          </div>
          <div style={{ ...ROW, borderTop: "2px solid var(--ac-line-strong)", fontWeight: 700 }}>
            <span>Total</span>
            {/* Through `invoiceTotal`, the single place net and tax are added,
                so this figure cannot differ from the one in the list. */}
            <span className="ac-num tabular-nums">{formatMoney(total, invoice.currency)}</span>
          </div>
        </section>

        {invoice.payment?.orderId && (
          <p style={{ marginTop: "16px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Gateway reference: {invoice.payment.orderId}
          </p>
        )}

        <footer style={{ marginTop: "24px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {invoice.status === "void"
            ? "This invoice has been voided. The number is kept so the sequence has no gaps."
            : "Quote the invoice number on any transfer so the payment can be matched."}
        </footer>
      </article>
    </AdminShell>
  );
}

/**
 * Separate from the component so its return type can be named above without
 * repeating the select — and so a column added here cannot drift from the one
 * the page renders.
 */
async function loadInvoice(id: string) {
  return prisma.invoice.findUnique({
    where: { id },
    select: {
      id: true,
      number: true,
      kind: true,
      status: true,
      amount: true,
      tax: true,
      currency: true,
      issuedAt: true,
      dueAt: true,
      paidAt: true,
      notes: true,
      // Named columns: a `select` on User would carry `passwordHash`.
      student: { select: { id: true, firstName: true, lastName: true, username: true } },
      tutor: { select: { id: true, displayName: true } },
      package: { select: { id: true, subject: true, sessionsTotal: true } },
      payment: { select: { id: true, orderId: true } },
    },
  });
}

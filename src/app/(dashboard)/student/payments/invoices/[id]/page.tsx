import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { NotMigrated, PageTitle, Ref, StatusDot, studentButton, type DotTone } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { formatMoney } from "@/lib/money/decimal";
import { loadStudentInvoice, payableOnline } from "@/lib/student/payments";

import { PayInvoiceButton } from "../../_components/pay-invoice";
import { PrintButton } from "./print-button";

/**
 * One invoice, as the document (studentplan.md §S5: "Invoices — numbered,
 * downloadable PDFs", Done-when "every payment is visible with a downloadable
 * invoice").
 *
 * This route IS the download. `Invoice.pdfUrl` was read by the list and
 * written by nothing — there is no pdfkit, no puppeteer and no rendering
 * service in `package.json` — so the Download link appeared for no student
 * ever. Rather than adding a PDF service to fill a column, the invoice is a
 * page and the browser's own "Print → Save as PDF" produces the file, which is
 * the same decision the tutor payout statements already document and what
 * every accounting package on a laptop does anyway.
 *
 * What is still NOT here, and deliberately: "emailed on issue". There is no
 * invoice template among the nine keys in the console's email template
 * catalogue, so a module that started sending would be sending something
 * nobody has written or approved.
 */
export const metadata: Metadata = { title: "Invoice" };
export const dynamic = "force-dynamic";

/**
 * Print rules, scoped through `body:has(...)`.
 *
 * `visibility`, not `display`, on the ancestors: the sheet is nested several
 * levels inside the student shell, and hiding a parent with display would take
 * the sheet down with it. Lifting the sheet to the page box with absolute
 * positioning is also what drops the shell's rail gutter, which is on a
 * wrapper the sheet cannot reach from the inside.
 *
 * The `:has` guard is the part that is easy to leave out. React may keep a
 * hoisted style element across a client navigation, and without the guard,
 * printing any other student page afterwards would come out blank — every
 * element hidden and no sheet on the page to make visible again.
 */
const PRINT_RULES = `
@media print {
  body:has(.s5-invoice-sheet) { background: #fff !important; }
  body:has(.s5-invoice-sheet) * { visibility: hidden !important; }
  .s5-invoice-sheet, .s5-invoice-sheet * { visibility: visible !important; }
  .s5-invoice-sheet {
    position: absolute !important;
    left: 0; top: 0; width: 100%;
    margin: 0 !important; padding: 0 !important;
    border: 0 !important; box-shadow: none !important; background: #fff !important;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .s5-invoice-noprint { display: none !important; }
}
`;

/**
 * An absolute date, pinned to IST.
 *
 * The business invoices in rupees from India, and a document somebody files
 * has to read the same whichever machine rendered it — a server in a different
 * zone must not shift an issue date by a day. "3 days ago" is the other wrong
 * answer: a relative date on a printed invoice is meaningless the moment it
 * leaves the screen.
 */
const onDate = (value: Date | null): string =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }).format(value)
    : "—";

const STATUS_WORD: Record<string, { word: string; tone: DotTone }> = {
  paid: { word: "Paid", tone: "ok" },
  issued: { word: "Due", tone: "info" },
  void: { word: "Voided", tone: "idle" },
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="ac-section">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words" style={{ color: "var(--ac-ink)" }}>
        {children}
      </dd>
    </div>
  );
}

/**
 * One line of the money. `rule` is where the hairline goes, as an explicit
 * style rather than a border utility: Tailwind v4 borders default to
 * `currentColor`, which on this sheet would draw an ink-black rule through a
 * document meant to look typeset.
 */
function Line({
  label,
  amount,
  currency,
  strong,
  rule,
}: {
  label: React.ReactNode;
  amount: string;
  currency: string;
  strong?: boolean;
  rule?: "below" | "above";
}) {
  const weight = strong ? 600 : undefined;

  return (
    <div
      className="flex items-baseline justify-between gap-4 py-2"
      style={
        rule === "below"
          ? { borderBottom: "1px solid var(--ac-line)" }
          : rule === "above"
            ? { borderTop: "2px solid var(--ac-ink)" }
            : undefined
      }
    >
      <dt className="min-w-0" style={{ color: strong ? "var(--ac-ink)" : "var(--ac-ink-2)", fontWeight: weight }}>
        {label}
      </dt>
      <dd className="ac-num shrink-0 tabular-nums" style={{ fontWeight: weight }}>
        {formatMoney(amount, currency)}
      </dd>
    </div>
  );
}

export default async function StudentInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const { id } = await params;
  const result = await loadStudentInvoice(user.id, id);

  if (!result.ok) {
    if (result.reason === "not-migrated") {
      return (
        <div className="flex flex-col gap-7">
          <PageTitle title="Invoice" />
          <NotMigrated what="Invoices" />
        </div>
      );
    }
    /**
     * A 404 for an invoice that is not this student's, with no hint that the
     * id exists. The loader puts `studentId` in the WHERE, so "somebody
     * else's" and "no such invoice" are the same answer here, which is the
     * only answer that cannot be used to enumerate other families' numbers.
     */
    notFound();
  }

  const { invoice } = result;
  const billedTo = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email;
  const status = STATUS_WORD[invoice.status];

  return (
    <div className="flex flex-col gap-6">
      <style>{PRINT_RULES}</style>

      <div className="s5-invoice-noprint">
        <PageTitle
          title={`Invoice ${invoice.number}`}
          lede="Save as PDF for a reimbursement claim or your records. It opens your browser's print window."
          actions={
            <>
              {payableOnline(invoice) && <PayInvoiceButton invoiceId={invoice.id} tone="go" />}
              <PrintButton />
              <Link href="/student/payments/" {...studentButton("ghost")}>
                <ArrowLeft className="size-4" aria-hidden /> All payments
              </Link>
            </>
          }
        >
          {invoice.status === "issued" && !payableOnline(invoice) && (
            <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              {/* No page holds our bank details, so the team gives them. */}
              This invoice cannot be paid online.{" "}
              <Link
                href="/student/messages"
                style={{ color: "var(--ac-navy-500)" }}
                className="font-semibold underline underline-offset-2"
              >
                Message the IBGram team
              </Link>{" "}
              for the bank account details, and quote {invoice.number} on the transfer.
            </p>
          )}
        </PageTitle>
      </div>

      <article
        className="s5-invoice-sheet st-card flex min-w-0 max-w-[46rem] flex-col gap-6 p-5 sm:p-8"
        style={{ color: "var(--ac-ink)" }}
      >
        <header
          className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4 border-b pb-5"
          style={{ borderColor: "var(--ac-ink)" }}
        >
          <div className="min-w-0">
            <p className="ac-title">IB Gram</p>
            <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>
              {invoice.kind === "resource" ? "IB & IGCSE Resources · www.ibgram.com/resources" : "IB & IGCSE tuition"}
            </p>
          </div>
          <dl className="grid shrink-0 grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-1 sm:text-right">
            <Fact label="Invoice number">
              <Ref value={invoice.number} />
            </Fact>
            <Fact label="Status">{status ? <StatusDot tone={status.tone} label={status.word} /> : invoice.status}</Fact>
          </dl>
        </header>

        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
          <Fact label="Billed to">{billedTo}</Fact>
          <Fact label="Issued">{onDate(invoice.issuedAt)}</Fact>
          <Fact label="Due">{onDate(invoice.dueAt)}</Fact>
          <Fact label="Paid">{onDate(invoice.paidAt)}</Fact>
        </dl>

        <section className="min-w-0">
          <h2 className="ac-section mb-1">What this is for</h2>
          <dl className="min-w-0">
            <Line
              label={invoice.lineLabel}
              amount={invoice.amount}
              currency={invoice.currency}
              rule="below"
            />
            <Line label="Tax" amount={invoice.tax} currency={invoice.currency} />
            {/* Through `total`, which the loader gets from `invoiceTotal` — the
                one place net and tax are added — so this figure cannot differ
                from the one in the payments list. */}
            <Line label="Total" amount={invoice.total} currency={invoice.currency} strong rule="above" />
          </dl>
        </section>

        {invoice.tutorName && (
          <p style={{ color: "var(--ac-ink-2)" }}>
            Tutor: {invoice.tutorName}
          </p>
        )}

        {/* Only once paid: an unpaid invoice's open order is an attempt, not a reference. */}
        {invoice.status === "paid" && invoice.orderId && (
          <p className="min-w-0 break-words text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Gateway reference: <Ref value={invoice.orderId} />
          </p>
        )}

        <footer className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {invoice.status === "void"
            ? "This invoice has been voided. The number is kept so the sequence has no gaps."
            : invoice.status === "paid"
              ? "Paid in full. Nothing further is owed on this invoice."
              : "Quote the invoice number on any transfer so the payment can be matched to your account."}
        </footer>
      </article>

      <p className="s5-invoice-noprint text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Something wrong with this invoice?{" "}
        <Link
          href="/student/messages"
          style={{ color: "var(--ac-navy-500)" }}
          className="font-semibold underline underline-offset-2"
        >
          Message the IBGram team
        </Link>{" "}
        — it is dealt with in writing, so you always have the record.
      </p>
    </div>
  );
}

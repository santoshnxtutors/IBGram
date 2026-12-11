import type { ReactNode } from "react";

import { EmptyInvite, Panel, Ref } from "@/components/tutor";
import { formatMoney, type Money } from "@/lib/money/decimal";
import { displayCommission, rateChangeBetween } from "@/lib/tutor/commission-display";
import { LEDGER_STATE_LABELS, type LedgerRow, type LedgerState, type LedgerTotals } from "@/lib/tutor/earnings-ledger";

import { monthKey, monthLabel } from "./t4-history";
import { DisputeForm } from "./t4-islands";

/**
 * The shared pieces of the three T4 surfaces.
 *
 * Directive-free, so a server component renders it directly and no money ever
 * crosses a serialisation boundary as a number. Every amount is a
 * `Prisma.Decimal` until `formatMoney` — the one sanctioned place in
 * `src/lib/money/decimal.ts` where a Decimal becomes text — turns it into the
 * string on screen.
 *
 * It deliberately does NOT use the `Money` mark from `@/components/tutor`.
 * That mark does `Number(amount)` on its way to `Intl`, which is correct for
 * the console but puts a float in the path of every figure on this lane's
 * pages, and this lane's rule is that there is no float anywhere.
 *
 * Every amount carries `data-money`, so the "Hide amounts" switch blurs it.
 */

/**
 * The ledger is a real `<table>` from `lg` up and a stack of labelled rows
 * below it — and the two switch at the SAME breakpoint: the label that only a
 * phone needs hides at `lg` exactly where the table head appears.
 *
 * `lg`, not `sm`, for the ledger: the tutor shell puts a 248px rail beside the
 * content from 768px, so at 768 a six-column ledger has about 450px to live in
 * and would scroll sideways. The four-column roll-ups fit, and switch at `sm`.
 */
const HEAD_CELL = "px-3 py-2.5 text-[13px] font-semibold";
const HEAD_STYLE = { color: "var(--ac-ink-3)" };

/** A state as a word on a soft chip. Green only for money that has landed. */
const CHIP: Record<LedgerState, { background: string; color: string }> = {
  pending: { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" },
  approved: { background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" },
  "in-payout": { background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" },
  paid: { background: "var(--tu-money-soft)", color: "var(--tu-money)" },
};

export function Chip({ children, style }: { children: ReactNode; style: { background: string; color: string } }) {
  return (
    <span className="inline-flex min-h-6 items-center rounded-full px-2.5 text-[12px] font-semibold" style={style}>
      {children}
    </span>
  );
}

export function shortDate(at: Date): string {
  return at.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export function longDate(at: Date | null): string {
  return at ? at.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
}

export function periodLabel(start: Date, end: Date): string {
  // The stored end is exclusive, so the last day a tutor taught in the period
  // is the day before it. Showing the exclusive bound reads as a period that
  // overlaps the next one.
  const last = new Date(end.getTime() - 1);
  return `${shortDate(start)} – ${longDate(last)}`;
}

/** The label a figure carries on a phone. Hidden exactly where the table head appears. */
function Stacked({ label, at }: { label: ReactNode; at: "sm" | "lg" }) {
  return (
    <span
      className={`t4-stacked text-[13px] font-semibold ${at === "sm" ? "sm:hidden" : "lg:hidden"}`}
      style={{ color: "var(--ac-ink-3)" }}
    >
      {label}
    </span>
  );
}

/** A ledger figure cell: label and figure on one line on a phone, label above it on a tablet, a column from `lg`. */
const LEDGER_FIG_TD = "t4-cell block min-w-0 lg:table-cell lg:px-3 lg:py-3 lg:text-right lg:align-top";
const LEDGER_FIG_BOX = "flex items-baseline justify-between gap-3 sm:flex-col sm:items-start sm:justify-start sm:gap-0.5 lg:block";

/**
 * One line of a tutor's pay, with the working shown.
 *
 * Gross, the fee, the RATE that produced the fee and where that rate came
 * from, and what is left — all on the row, because a net with no working is
 * the figure people dispute. The row id underneath is the ledger coordinate:
 * a `Payment.id` for tuition, or the `txnId` of the balanced group that
 * `recordSessionDelivered` wrote for a package session.
 *
 * A `<tbody>` per line, holding the figures row and the working row, so the
 * line, its reference and its query form stay one element (`.t4-lines`).
 */
export function LedgerRowView({
  row,
  currency,
  showDispute = true,
}: {
  row: LedgerRow;
  currency: string;
  /** Off inside a printed statement: a form is not part of a tax document. */
  showDispute?: boolean;
}) {
  const rate = displayCommission(row, currency);
  const duration = row.durationMinutes > 0 ? `${row.durationMinutes} min` : null;
  const source = row.subject ?? (duration ? "Class" : "Payment");

  return (
    <tbody className="t4-lines block border-t first-of-type:border-t-0 lg:table-row-group" style={{ borderColor: "var(--ac-line)" }}>
      <tr className="grid grid-cols-1 gap-x-4 gap-y-2 px-4 pt-3.5 sm:grid-cols-3 lg:table-row lg:p-0">
        <td className="block sm:col-span-3 lg:table-cell lg:whitespace-nowrap lg:py-3 lg:pl-4 lg:pr-3 lg:align-top">
          <span className="tu-fig text-[13px] lg:text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
            <span className="lg:hidden">{longDate(row.earnedAt)}</span>
            <span className="hidden lg:inline">{shortDate(row.earnedAt)}</span>
          </span>
        </td>

        <td className="block min-w-0 sm:col-span-3 lg:table-cell lg:px-3 lg:py-3 lg:align-top">
          <span className="block break-words font-semibold" style={{ color: "var(--ac-ink)" }}>
            {row.studentName}
          </span>
          <span className="block break-words text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {[source, duration].filter(Boolean).join(" · ")}
          </span>
          {row.covers && (
            <span className="block break-words text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              {row.covers}
            </span>
          )}
        </td>

        <td className={LEDGER_FIG_TD}>
          <span className={LEDGER_FIG_BOX}>
            <Stacked label="Gross" at="lg" />
            <span className="tu-fig whitespace-nowrap" data-money="">
              {formatMoney(row.gross, currency)}
            </span>
          </span>
        </td>

        <td className={LEDGER_FIG_TD}>
          <span className={LEDGER_FIG_BOX}>
            <Stacked label="IB Gram fee" at="lg" />
            <span className="min-w-0 text-right sm:text-left lg:text-right">
              <span className="tu-fig block whitespace-nowrap" style={{ color: "var(--ac-ink-2)" }} data-money="">
                −{formatMoney(row.commission, currency)}
              </span>
              <span className="block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                {rate.rate} · {rate.source}
              </span>
            </span>
          </span>
        </td>

        <td className={LEDGER_FIG_TD}>
          <span className={LEDGER_FIG_BOX}>
            <Stacked label="You keep" at="lg" />
            <span className="tu-fig whitespace-nowrap font-semibold" style={{ color: "var(--ac-navy-900)" }} data-money="">
              {formatMoney(row.net, currency)}
            </span>
          </span>
        </td>

        <td className="t4-cell-status block sm:col-span-3 lg:table-cell lg:py-3 lg:pl-3 lg:pr-4 lg:align-top">
          <span className="flex flex-wrap items-center gap-2 lg:justify-end">
            <Chip style={CHIP[row.state]}>{LEDGER_STATE_LABELS[row.state]}</Chip>
            {/* Recorded from the Studio join, never deducted: finance reviews the
                draft statement that covers it. Words on the chip, not colour alone. */}
            {row.lateStartMinutes ? (
              <Chip style={{ background: "var(--tu-attention-soft)", color: "var(--ac-ink)" }}>
                Started {row.lateStartMinutes} min late · under review
              </Chip>
            ) : null}
          </span>
        </td>
      </tr>

      {/* The working, and the way out of it. Full width under the row at every
          size: a dispute form squeezed into a 100px column is a dispute
          nobody raises. */}
      <tr className="block lg:table-row">
        <td colSpan={6} className="t4-working block px-4 pb-3.5 pt-2 lg:table-cell lg:pb-3 lg:pt-0">
          <span className="flex min-w-0 flex-col gap-1.5">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              <span className="lg:hidden">{rate.explanation}</span>
              <Ref value={row.id} className="text-[12px]" />
            </span>
            {showDispute && (
              <DisputeForm
                row={{
                  rowId: row.id,
                  earnedAt: longDate(row.earnedAt),
                  student: row.studentName,
                  subject: row.subject ?? "",
                  gross: formatMoney(row.gross, currency),
                  commission: formatMoney(row.commission, currency),
                  net: formatMoney(row.net, currency),
                  rate: `${rate.rate} (${rate.source})`,
                }}
              />
            )}
          </span>
        </td>
      </tr>
    </tbody>
  );
}

/** The column heads. Hidden below `lg`, where every figure carries its own label. */
export function LedgerHeader() {
  return (
    <thead className="hidden lg:table-header-group" style={{ background: "var(--ac-surface-2)" }}>
      <tr className="border-b" style={{ borderColor: "var(--ac-line)" }}>
        <th scope="col" className={`${HEAD_CELL} pl-4 text-left`} style={HEAD_STYLE}>
          Date
        </th>
        <th scope="col" className={`${HEAD_CELL} text-left`} style={HEAD_STYLE}>
          Session
        </th>
        <th scope="col" className={`${HEAD_CELL} text-right`} style={HEAD_STYLE}>
          Gross
        </th>
        <th scope="col" className={`${HEAD_CELL} text-right`} style={HEAD_STYLE}>
          IB Gram fee
        </th>
        <th scope="col" className={`${HEAD_CELL} text-right`} style={HEAD_STYLE}>
          You keep
        </th>
        <th scope="col" className={`${HEAD_CELL} pr-4 text-right`} style={HEAD_STYLE}>
          Status
        </th>
      </tr>
    </thead>
  );
}

/**
 * "Your commission went up from 20% to 25%" — above the lines that prove it.
 *
 * The answer to "why is this month less than last month", which is usually a
 * rule change the tutor was never shown. It is the single most common earnings
 * dispute, and it was costing a reply every time because nothing on the page
 * said the rate had moved.
 *
 * Renders nothing when the rate held, and nothing when either month was priced
 * at more than one rate — `rateChangeBetween` refuses a month that disagrees
 * with itself rather than naming one of its two rates.
 *
 * Months come from `monthKey` at its default zone, which is the same call
 * `earningsHistory` makes for the "Month by month" roll-up further down the
 * page. Passing a different zone here would let the note put a late-evening
 * class in a different month from the table it sits above.
 */
export function RateChangeNote({ rows, currency }: { rows: readonly LedgerRow[]; currency: string }) {
  const months = [...new Set(rows.map((row) => monthKey(row.earnedAt)))].sort();
  const current = months[months.length - 1];
  // The previous month that was TAUGHT in, not the previous calendar month: a
  // tutor who took August off is still comparing September against July.
  const previous = months[months.length - 2];
  if (!current || !previous) return null;

  const inMonth = (key: string) => rows.filter((row) => monthKey(row.earnedAt) === key);
  const change = rateChangeBetween(inMonth(previous), inMonth(current), currency);
  if (!change) return null;

  const up = change.direction === "up";

  return (
    <p
      // Ink on a soft tint. Orange is a fill here (the dot), never the words,
      // and the sentence carries the direction itself, so colour is never the
      // only thing saying which way the rate went.
      className="flex items-baseline gap-2.5 border-b px-4 py-3 text-[14px]"
      style={{
        borderColor: "var(--ac-line)",
        background: up ? "var(--tu-attention-soft)" : "var(--ac-surface-2)",
        color: "var(--ac-ink)",
      }}
    >
      {up && (
        <span aria-hidden className="size-2 shrink-0 translate-y-[-1px] rounded-full" style={{ background: "var(--tu-attention)" }} />
      )}
      <span className="min-w-0">
        <strong className="font-semibold">{monthLabel(current)}:</strong> {change.sentence}
      </span>
    </p>
  );
}

export function LedgerTable({
  rows,
  currency,
  empty,
  showDispute = true,
}: {
  rows: readonly LedgerRow[];
  currency: string;
  empty?: ReactNode;
  /**
   * The dispute affordances: the per-line query form, and the rate-change note
   * that answers the dispute before it is raised. Off inside a printed
   * statement — a form is not part of a tax document, and a note comparing two
   * months is wrong on a document that covers one payout period.
   */
  showDispute?: boolean;
}) {
  if (rows.length === 0) {
    return (
      empty ?? (
        <EmptyInvite title="No sessions in this period">
          Every class you teach and every payment a student makes appears here the day it lands, with the fee and
          what you keep spelled out beside it.
        </EmptyInvite>
      )
    );
  }

  return (
    <Panel>
      {showDispute && <RateChangeNote rows={rows} currency={currency} />}
      <table className="t4-ledger block w-full border-collapse lg:table">
        <LedgerHeader />
        {rows.map((row) => (
          <LedgerRowView key={row.id} row={row} currency={currency} showDispute={showDispute} />
        ))}
      </table>
    </Panel>
  );
}

/**
 * Three figures and the count behind them.
 *
 * Used for a period total, a month, a student and a subject, so the same three
 * numbers always appear in the same order wherever a tutor looks.
 */
export function TotalsStrip({
  totals,
  currency,
  label,
  className,
}: {
  totals: LedgerTotals;
  currency: string;
  label?: ReactNode;
  className?: string;
}) {
  return (
    // `t4-totals` is a hook, not a style: `e2e/tutor-earnings.spec.ts` adds up
    // the rendered lines and compares them against this strip, and it has to
    // find the strip without guessing at a position in the DOM. It reads the
    // three `.ac-num` figures in order — gross, fee, what you keep — so the
    // line count is a `tu-fig`, never an `ac-num`.
    <div
      className={`t4-totals grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3.5 sm:grid-cols-4 sm:items-end ${className ?? ""}`}
      style={{ background: "var(--ac-surface-2)" }}
    >
      <span className="min-w-0">
        <span className="ac-section block" style={{ color: "var(--ac-ink)" }}>
          {label ?? "Total"}
        </span>
        <span className="block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          <span className="tu-fig">{totals.sessions}</span> {totals.sessions === 1 ? "line" : "lines"}
        </span>
      </span>
      <Figure label="Gross">{formatMoney(totals.gross, currency)}</Figure>
      <Figure label="IB Gram fee">−{formatMoney(totals.commission, currency)}</Figure>
      <Figure label="You keep" strong>
        {formatMoney(totals.net, currency)}
      </Figure>
    </div>
  );
}

function Figure({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <span className="min-w-0 sm:text-right">
      <span className="ac-section block">{label}</span>
      <span
        className={`ac-num tu-fig block whitespace-nowrap ${strong ? "text-[17px] font-semibold" : ""}`}
        style={{ color: strong ? "var(--ac-navy-900)" : "var(--ac-ink)" }}
        data-money=""
      >
        {children}
      </span>
    </span>
  );
}

/** A roll-up table: month, student or subject against the same three figures. */
export function RollUpTable({
  rows,
  currency,
  heading,
}: {
  rows: ReadonlyArray<{ key: string; label: string; totals: LedgerTotals }>;
  currency: string;
  heading: string;
}) {
  if (rows.length === 0) {
    return (
      <p style={{ color: "var(--ac-ink-2)" }}>
        Nothing to group yet — this fills in as soon as you have taught in more than one month.
      </p>
    );
  }

  // A figure cell: labelled on a phone, a right-aligned column from `sm`, the
  // same breakpoint at which the head appears.
  const fig = "block sm:table-cell sm:whitespace-nowrap sm:px-3 sm:py-2.5 sm:text-right sm:align-top";
  const box = "flex items-baseline justify-between gap-3 sm:block";

  return (
    <Panel>
      <table className="block w-full border-collapse sm:table">
        <thead className="hidden sm:table-header-group" style={{ background: "var(--ac-surface-2)" }}>
          <tr className="border-b" style={{ borderColor: "var(--ac-line)" }}>
            <th scope="col" className={`${HEAD_CELL} pl-4 text-left`} style={HEAD_STYLE}>
              {heading}
            </th>
            <th scope="col" className={`${HEAD_CELL} text-right`} style={HEAD_STYLE}>
              Lines
            </th>
            <th scope="col" className={`${HEAD_CELL} text-right`} style={HEAD_STYLE}>
              IB Gram fee
            </th>
            <th scope="col" className={`${HEAD_CELL} pr-4 text-right`} style={HEAD_STYLE}>
              You keep
            </th>
          </tr>
        </thead>
        <tbody className="block sm:table-row-group">
          {rows.map((row) => (
            <tr
              key={row.key}
              className="grid grid-cols-1 gap-y-1 border-t px-4 py-3 first:border-t-0 sm:table-row sm:p-0"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <th
                scope="row"
                className="block min-w-0 break-words text-left font-semibold sm:table-cell sm:py-2.5 sm:pl-4 sm:pr-3 sm:align-top"
                style={{ color: "var(--ac-ink)" }}
              >
                {row.label}
              </th>
              <td className={fig}>
                <span className={box}>
                  <Stacked label="Lines" at="sm" />
                  <span className="tu-fig">{row.totals.sessions}</span>
                </span>
              </td>
              <td className={fig}>
                <span className={box}>
                  <Stacked label="IB Gram fee" at="sm" />
                  <span className="tu-fig" style={{ color: "var(--ac-ink-2)" }} data-money="">
                    −{formatMoney(row.totals.commission, currency)}
                  </span>
                </span>
              </td>
              <td className={`${fig} sm:pr-4`}>
                <span className={box}>
                  <Stacked label="You keep" at="sm" />
                  <span className="tu-fig font-semibold" style={{ color: "var(--ac-navy-900)" }} data-money="">
                    {formatMoney(row.totals.net, currency)}
                  </span>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

/**
 * Print rules for the statement and the invoice.
 *
 * Scoped through `body:has(.t4-print)` so they can only ever apply on a page
 * that actually renders a document. React hoists a `<style>` and may keep it
 * across a client navigation; without the `:has` guard, printing any other
 * dashboard page afterwards would come out with the navigation missing.
 */
export function PrintRules() {
  return (
    <style>{`
      @media print {
        body:has(.t4-print) nav,
        body:has(.t4-print) .t4-print-hide { display: none !important; }
        body:has(.t4-print) main { padding: 0 !important; max-width: none !important; }
        body:has(.t4-print) * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

        /* The ledger is a table from 1024px, and a sheet of A4 is about 794
           CSS pixels wide — so without this the statement prints as the
           stacked phone layout, four pages long. The same table, with the
           phone-only labels hidden. */
        .t4-print .t4-ledger { display: table !important; width: 100%; border-collapse: collapse; }
        .t4-print .t4-ledger thead { display: table-header-group !important; }
        .t4-print .t4-ledger tbody { display: table-row-group !important; }
        .t4-print .t4-ledger tr { display: table-row !important; }
        .t4-print .t4-ledger :is(th, td) { display: table-cell !important; padding: 6px 8px; vertical-align: top; }
        .t4-print .t4-stacked { display: none !important; }
        .t4-print .t4-cell,
        .t4-print .t4-cell *,
        .t4-print .t4-cell-status { text-align: right !important; }
        .t4-print .t4-cell > span,
        .t4-print .t4-cell-status > span { display: block !important; }
        /* A line must not be split across two sheets: half a figure on page 2
           is exactly the kind of thing an accountant queries. */
        .t4-print .t4-lines { break-inside: avoid; }
      }
    `}</style>
  );
}

/**
 * A row of the document header: a label and its value, stacked on a phone.
 */
export function DocFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </dt>
      <dd className="mt-0.5 min-w-0 break-words" style={{ color: "var(--ac-ink)" }}>
        {children}
      </dd>
    </div>
  );
}

/** The money a statement or an invoice settles, as three lines and a total. */
export function DocTotals({
  gross,
  commission,
  net,
  currency,
  netLabel = "Net payable to you",
}: {
  gross: Money;
  commission: Money;
  net: Money;
  currency: string;
  netLabel?: string;
}) {
  return (
    <dl className="ml-auto w-full max-w-sm">
      <Line label="Gross earnings">{formatMoney(gross, currency)}</Line>
      <Line label="Less IB Gram commission">−{formatMoney(commission, currency)}</Line>
      <div
        className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t-2 pt-3"
        style={{ borderColor: "var(--ac-navy-900)" }}
      >
        <dt className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          {netLabel}
        </dt>
        <dd className="tu-fig-xl" style={{ color: "var(--ac-navy-900)" }} data-money="">
          {formatMoney(net, currency)}
        </dd>
      </div>
    </dl>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt style={{ color: "var(--ac-ink-2)" }}>{label}</dt>
      <dd className="tu-fig whitespace-nowrap" style={{ color: "var(--ac-ink)" }} data-money="">
        {children}
      </dd>
    </div>
  );
}

/**
 * The statement and the self-billing invoice.
 *
 * ONE component for both, because they are the same money described twice:
 * the statement is what IB Gram paid and why, the invoice is the same amount
 * in the form a tax return wants. Two components would eventually disagree
 * about a figure, and a tutor would be holding two documents for one payment
 * that do not match.
 *
 * `className="t4-print"` is what arms the print rules. Everything that is not
 * part of the document — the back link, the print button — carries
 * `t4-print-hide`, so what comes out of the printer is the document and
 * nothing else.
 */
export function StatementDocument({
  variant,
  number,
  tutorName,
  period,
  issuedOn,
  method,
  reference,
  paidOn,
  rows,
  gross,
  commission,
  net,
  currency,
  problems,
  children,
}: {
  variant: "statement" | "invoice";
  number: string;
  tutorName: string;
  period: string;
  issuedOn: string;
  method: string;
  reference: string | null;
  paidOn: string;
  rows: readonly LedgerRow[];
  gross: Money;
  commission: Money;
  net: Money;
  currency: string;
  /** Any way the stored figures disagree with the lines. Empty is the norm. */
  problems: readonly string[];
  children?: ReactNode;
}) {
  const invoice = variant === "invoice";
  const paid = paidOn !== "—";

  return (
    <article className="t4-print tu-panel flex min-w-0 flex-col gap-6 p-5 md:gap-8 md:p-8 print:border-0 print:p-0 print:shadow-none">
      <header
        className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4 border-b-2 pb-5"
        style={{ borderColor: "var(--ac-navy-900)" }}
      >
        <div className="min-w-0 flex-1 basis-[280px]">
          <p className="ac-title">{invoice ? "Self-billing invoice" : "Payout statement"}</p>
          <p className="mt-1 max-w-[52ch]" style={{ color: "var(--ac-ink-2)" }}>
            {invoice
              ? "Raised by IB Gram on your behalf for the teaching in this period. Keep it for your own tax records."
              : "What IB Gram owed you for this period, and the lines it was worked out from."}
          </p>
        </div>
        <dl className="grid min-w-0 shrink-0 grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-1 sm:text-right">
          <DocFact label={invoice ? "Invoice number" : "Statement"}>
            <span className="tu-fig break-all text-[14px]">{number}</span>
          </DocFact>
          <DocFact label={invoice ? "Issued" : "Period"}>
            <span className="tu-fig text-[14px]">{invoice ? issuedOn : period}</span>
          </DocFact>
          {!invoice && (
            <div className="col-span-2 sm:col-span-1">
              <dt className="sr-only">Status</dt>
              <dd>
                <Chip
                  style={
                    paid
                      ? { background: "var(--tu-money-soft)", color: "var(--tu-money)" }
                      : { background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
                  }
                >
                  {paid ? `Paid ${paidOn}` : "Approved, awaiting transfer"}
                </Chip>
              </dd>
            </div>
          )}
        </dl>
      </header>

      <dl className="grid grid-cols-1 gap-x-8 gap-y-4 min-[420px]:grid-cols-2 lg:grid-cols-4">
        <DocFact label="Tutor">{tutorName}</DocFact>
        <DocFact label="Period">
          <span className="tu-fig text-[14px]">{period}</span>
        </DocFact>
        <DocFact label="Paid by">{method}</DocFact>
        <DocFact label="Bank reference">
          {reference ? <span className="tu-fig break-all text-[14px]">{reference}</span> : "—"}
        </DocFact>
      </dl>

      {problems.length > 0 && (
        <div
          role="alert"
          className="rounded-[var(--ac-radius)] border px-4 py-3"
          style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
        >
          <p className="font-semibold">This document does not add up, and that is worth querying.</p>
          <ul className="mt-1.5 list-disc pl-5">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      <section className="flex min-w-0 flex-col gap-3">
        <h2 className="tu-section">{rows.length === 1 ? "The line behind it" : "The lines behind it"}</h2>
        <LedgerTable
          rows={rows}
          currency={currency}
          showDispute={false}
          empty={
            <EmptyInvite title="No lines on this statement">
              The statement carries a figure but none of the sessions behind it are still readable. Query it and
              finance will reconstruct the period for you.
            </EmptyInvite>
          }
        />
      </section>

      <section className="flex flex-col gap-3">
        <DocTotals
          gross={gross}
          commission={commission}
          net={net}
          currency={currency}
          netLabel={invoice ? "Invoice total" : "Paid to you"}
        />
        <p className="ml-auto w-full max-w-sm text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {invoice
            ? "Self-billed by IB Gram. No tax has been deducted or added by IB Gram; declaring this income is yours to do."
            : paid
              ? `Transferred on ${paidOn}.`
              : "Approved. The transfer has not been made yet."}
        </p>
      </section>

      {children}
    </article>
  );
}

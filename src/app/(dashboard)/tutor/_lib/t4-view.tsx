import type { ReactNode } from "react";

import { EmptyInvite, Panel, Ref, Spine, StatusDot, type DotTone, type SpineState } from "@/components/tutor";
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
 */

/** One shared grid template, used by the header strip AND by every row. */
const LEDGER_COLS = "lg:grid-cols-[100px_minmax(0,1fr)_104px_116px_104px_120px]";

/**
 * The restack happens at `lg`, not at `md`.
 *
 * The tutor shell puts a 240px side rail beside the content from 768px up, so
 * at exactly 768px a row has about 500px to live in — less than this table's
 * fixed columns add up to. Restacking at `md` would therefore produce the one
 * thing the brief rules out: a dashboard that scrolls sideways on a tablet.
 */
const SPINE: Record<LedgerState, SpineState> = {
  pending: "idle",
  approved: "active",
  "in-payout": "active",
  paid: "done",
};

const DOT: Record<LedgerState, DotTone> = {
  pending: "idle",
  approved: "info",
  "in-payout": "info",
  paid: "ok",
};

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

/** A labelled figure, used only below `lg` where the table is stacked. */
function Stacked({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <span className={`t4-stacked flex items-baseline justify-between gap-3 lg:hidden ${className ?? ""}`}>
      <span className="ac-section">{label}</span>
      <span className="ac-num tabular-nums">{children}</span>
    </span>
  );
}

export function Cell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={`t4-cell ac-num hidden tabular-nums lg:block lg:text-right ${className ?? ""}`}>{children}</span>
  );
}

/**
 * One line of a tutor's pay, with the working shown.
 *
 * Gross, the fee, the RATE that produced the fee and where that rate came
 * from, and what is left — all on the row, because a net with no working is
 * the figure people dispute. The row id underneath is the ledger coordinate:
 * a `Payment.id` for tuition, or the `txnId` of the balanced group that
 * `recordSessionDelivered` wrote for a package session.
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
    <Spine
      state={SPINE[row.state]}
      className={`t4-lines grid grid-cols-1 gap-x-4 gap-y-2 px-3 py-3 lg:items-start ${LEDGER_COLS}`}
    >
      <span className="font-semibold lg:pt-px" style={{ color: "var(--ac-ink)" }}>
        <span className="lg:hidden">{longDate(row.earnedAt)}</span>
        <span className="hidden lg:inline">{shortDate(row.earnedAt)}</span>
      </span>

      <span className="min-w-0">
        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {row.studentName}
        </span>
        <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {[source, duration].filter(Boolean).join(" · ")}
        </span>
        {row.covers && (
          <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {row.covers}
          </span>
        )}
      </span>

      <Stacked label="Gross">{formatMoney(row.gross, currency)}</Stacked>
      <Cell>{formatMoney(row.gross, currency)}</Cell>

      <Stacked label={`IB Gram fee · ${rate.rate}`}>−{formatMoney(row.commission, currency)}</Stacked>
      <span className="t4-cell hidden lg:block lg:text-right">
        <span className="ac-num block tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
          −{formatMoney(row.commission, currency)}
        </span>
        <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {rate.rate} · {rate.source}
        </span>
      </span>

      <Stacked label="You keep">{formatMoney(row.net, currency)}</Stacked>
      <Cell className="font-semibold">{formatMoney(row.net, currency)}</Cell>

      <span className="t4-cell-status flex flex-wrap items-center justify-between gap-2 lg:block lg:text-right">
        <StatusDot tone={DOT[row.state]} label={LEDGER_STATE_LABELS[row.state]} />
        {/* Recorded from the Studio join, never deducted: finance reviews the
            draft statement that covers it. Words beside the dot, not colour alone. */}
        {row.lateStartMinutes ? (
          <span className="block lg:mt-1">
            <StatusDot tone="warn" label={`Started ${row.lateStartMinutes} min late · under review`} />
          </span>
        ) : null}
      </span>

      {/* The working, and the way out of it. Full width under the row at every
          size: a dispute form squeezed into a 100px column is a dispute
          nobody raises. */}
      <span className="t4-working flex min-w-0 flex-col gap-2 lg:col-span-6">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          <span className="lg:hidden">{rate.explanation}</span>
          <Ref value={row.id} />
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
    </Spine>
  );
}

/** The header strip. Same template as the rows, or the columns do not line up. */
export function LedgerHeader() {
  return (
    <div
      className={`t4-lines-head hidden border-b px-3 py-2 lg:grid lg:items-center lg:gap-x-4 ${LEDGER_COLS}`}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
    >
      <span className="ac-section">Date</span>
      <span className="ac-section">Session</span>
      <span className="ac-section text-right">Gross</span>
      <span className="ac-section text-right">IB Gram fee</span>
      <span className="ac-section text-right">You keep</span>
      <span className="ac-section text-right">Status</span>
    </div>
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
      // Text-safe tokens only. The fill-only --ac-orange-500 / --ac-green-600
      // fail AA as text, and the sentence carries the direction in words
      // anyway, so the colour is never the only thing saying which way it went.
      className="border-b px-3 py-2.5"
      style={{
        borderColor: "var(--ac-line)",
        background: up ? "var(--ac-warn-50)" : "var(--ac-ok-50)",
        color: up ? "var(--ac-warn)" : "var(--ac-ok)",
      }}
    >
      <strong className="font-semibold">{monthLabel(current)}:</strong> {change.sentence}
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
      <LedgerHeader />
      <ul>
        {rows.map((row, index) => (
          <li
            key={row.id}
            className={index > 0 ? "border-t" : undefined}
            style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
          >
            <LedgerRowView row={row} currency={currency} showDispute={showDispute} />
          </li>
        ))}
      </ul>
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
    // find the strip without guessing at a position in the DOM.
    <div
      className={`t4-totals grid grid-cols-2 gap-x-4 gap-y-2 px-3 py-3 sm:grid-cols-4 ${className ?? ""}`}
      style={{ background: "var(--ac-surface-2)" }}
    >
      <span className="min-w-0">
        <span className="ac-section block">{label ?? "Total"}</span>
        <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {totals.sessions} {totals.sessions === 1 ? "line" : "lines"}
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
      <span className={`ac-num block tabular-nums ${strong ? "font-semibold" : ""}`}>{children}</span>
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

  return (
    <Panel>
      <div
        className="hidden border-b px-3 py-2 sm:grid sm:grid-cols-[minmax(0,1fr)_64px_112px_112px] sm:items-center sm:gap-x-4"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <span className="ac-section">{heading}</span>
        <span className="ac-section text-right">Lines</span>
        <span className="ac-section text-right">IB Gram fee</span>
        <span className="ac-section text-right">You keep</span>
      </div>
      <ul>
        {rows.map((row, index) => (
          <li
            key={row.key}
            className={`grid grid-cols-1 gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_64px_112px_112px] sm:items-center ${index > 0 ? "border-t" : ""}`}
            style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
          >
            <span className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
              {row.label}
            </span>
            <Stacked label="Lines">{row.totals.sessions}</Stacked>
            <span className="ac-num hidden tabular-nums sm:block sm:text-right">{row.totals.sessions}</span>
            <Stacked label="IB Gram fee">−{formatMoney(row.totals.commission, currency)}</Stacked>
            <span className="ac-num hidden tabular-nums sm:block sm:text-right" style={{ color: "var(--ac-ink-2)" }}>
              −{formatMoney(row.totals.commission, currency)}
            </span>
            <Stacked label="You keep">{formatMoney(row.totals.net, currency)}</Stacked>
            <span className="ac-num hidden font-semibold tabular-nums sm:block sm:text-right">
              {formatMoney(row.totals.net, currency)}
            </span>
          </li>
        ))}
      </ul>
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

        /* The lines table is laid out for a 1024px viewport, and a sheet of A4
           is about 794 CSS pixels wide — so without this the statement prints
           as the stacked phone layout, four pages long. The same six columns,
           narrower, and the stacked duplicates hidden. */
        .t4-print .t4-lines,
        .t4-print .t4-lines-head {
          display: grid !important;
          grid-template-columns: 72px minmax(0, 1fr) 84px 96px 84px 92px;
          align-items: start;
        }
        .t4-print .t4-stacked { display: none !important; }
        .t4-print .t4-cell { display: block !important; text-align: right; }
        .t4-print .t4-working { grid-column: 1 / -1; }
        .t4-print .t4-cell-status { display: block !important; text-align: right; }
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
      <dt className="ac-section">{label}</dt>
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
      <div className="mt-1 flex items-baseline justify-between gap-4 border-t pt-2" style={{ borderColor: "var(--ac-ink)" }}>
        <dt className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          {netLabel}
        </dt>
        <dd className="ac-num text-[length:var(--ac-text-lg)] font-semibold tabular-nums">{formatMoney(net, currency)}</dd>
      </div>
    </dl>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt style={{ color: "var(--ac-ink-2)" }}>{label}</dt>
      <dd className="ac-num tabular-nums">{children}</dd>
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

  return (
    <article className="t4-print flex min-w-0 flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4 border-b pb-5" style={{ borderColor: "var(--ac-ink)" }}>
        <div className="min-w-0">
          <p className="ac-title">{invoice ? "Self-billing invoice" : "Payout statement"}</p>
          <p className="mt-1 max-w-[52ch]" style={{ color: "var(--ac-ink-2)" }}>
            {invoice
              ? "Raised by IB Gram on your behalf for the teaching in this period. Keep it for your own tax records."
              : "What IB Gram owed you for this period, and the lines it was worked out from."}
          </p>
        </div>
        <dl className="grid shrink-0 grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-1 sm:text-right">
          <DocFact label={invoice ? "Invoice number" : "Statement"}>
            <span className="ac-data">{number}</span>
          </DocFact>
          <DocFact label={invoice ? "Issued" : "Period"}>{invoice ? issuedOn : period}</DocFact>
        </dl>
      </header>

      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
        <DocFact label="Tutor">{tutorName}</DocFact>
        <DocFact label="Period">{period}</DocFact>
        <DocFact label="Paid by">{method}</DocFact>
        <DocFact label="Bank reference">
          {reference ? <span className="ac-data">{reference}</span> : "—"}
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

      <section className="min-w-0">
        <h2 className="ac-section mb-2.5">{rows.length === 1 ? "The line behind it" : "The lines behind it"}</h2>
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

      <section className="flex flex-col gap-4 border-t pt-5" style={{ borderColor: "var(--ac-line)" }}>
        <DocTotals
          gross={gross}
          commission={commission}
          net={net}
          currency={currency}
          netLabel={invoice ? "Invoice total" : "Paid to you"}
        />
        <p className="ml-auto w-full max-w-sm text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {invoice
            ? "Self-billed by IB Gram. No tax has been deducted or added by IB Gram; declaring this income is yours to do."
            : paidOn !== "—"
              ? `Transferred on ${paidOn}.`
              : "Approved. The transfer has not been made yet."}
        </p>
      </section>

      {children}
    </article>
  );
}

import { round, toMoney, type Money } from "./decimal";
import type { SettlementLine } from "./reconcile";

/**
 * Reading a Razorpay settlement report.
 *
 * Pure, and deliberately separate from `reconcile`: comparing two lists is one
 * problem, and believing a CSV somebody downloaded from a dashboard is another.
 * This file only does the second one.
 *
 * The rule that shapes all of it: **a row is never silently dropped**. A
 * settlement report is the document that says how much money arrived, so a
 * parser that skips what it cannot read produces a reconciliation that looks
 * clean because the disagreeing lines were thrown away. Every row ends up in
 * exactly one of three places — `lines`, `errors` or `ignored` — and the counts
 * add up to the number of rows in the file, which is what the screen asserts.
 *
 * No float arithmetic anywhere. An amount goes from the CSV text straight into
 * `toMoney`, which refuses anything that is not a finite number rather than
 * coercing it; `Number("1,000.00")` would have been `NaN` and `parseFloat` of
 * it would have been `1`.
 */

/** A row we could not read, kept with its line number so it can be fixed. */
export type SettlementImportError = {
  /** 1-based line in the file, counting the header. */
  line: number;
  /** The row as it appeared, truncated — enough to find it in a spreadsheet. */
  raw: string;
  problem: string;
};

/** A row we read fine but which is not a payment settlement. */
export type IgnoredSettlementRow = {
  line: number;
  /** The report's own `type` value: refund, adjustment, transfer… */
  type: string;
};

export type SettlementImport = {
  lines: SettlementLine[];
  errors: SettlementImportError[];
  ignored: IgnoredSettlementRow[];
  /** Data rows seen, excluding the header. `lines + errors + ignored`. */
  rows: number;
};

/**
 * Column names, in the order we try them.
 *
 * Razorpay has shipped several shapes of this file — the dashboard settlement
 * export, the combined recon export, and the API's JSON with the same keys —
 * and they disagree about names. Matching on a list rather than one exact
 * header means an operator does not have to rename a column before uploading,
 * which is the point at which somebody edits the amounts by hand.
 */
const COLUMNS = {
  settlementRef: ["settlement_id", "settlementid", "settlement", "settlement_utr", "utr"],
  gatewayPaymentId: ["payment_id", "entity_id", "paymentid", "id"],
  orderId: ["order_id", "orderid", "order_receipt"],
  amount: ["amount", "gross_amount", "settlement_amount", "credit"],
  fee: ["fee", "fees"],
  tax: ["tax", "gst"],
  currency: ["currency"],
  settledAt: ["settled_at", "settlement_date", "settled_on", "created_at"],
  type: ["type", "entity_type"],
} as const;

/** The report is unreadable without these; everything else is optional. */
const REQUIRED: Array<keyof typeof COLUMNS> = ["settlementRef", "amount", "settledAt"];

/**
 * Only payment lines reconcile against `Payment`.
 *
 * A combined recon report also carries refunds, adjustments and transfers.
 * Compared against our payments those would every one read as
 * `missing_locally` — money the gateway settled that we have no row for —
 * which is a mismatch queue full of rows that are not mismatches, and a queue
 * nobody trusts is a queue nobody reads.
 */
const PAYMENT_TYPES = new Set(["payment", "payments", ""]);

/**
 * Split CSV into rows of fields.
 *
 * Hand-written rather than `text.split(",")` for the two things that actually
 * appear in these files: a quoted field containing a comma (notes and
 * descriptions are free text, and `"Sharma, Priya"` is one field, not two) and
 * a quoted field containing a newline, which no line-at-a-time parser can
 * survive. Doubled quotes inside a quoted field are one literal quote, which is
 * how every spreadsheet writes them.
 *
 * `\r` is dropped outside quotes, because a file saved on Windows ends every
 * line with CRLF and a trailing `\r` turns the last column of every row into a
 * value that matches nothing.
 */
function splitRows(text: string): Array<{ fields: string[]; line: number }> {
  const rows: Array<{ fields: string[]; line: number }> = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let touched = false;

  const endRow = () => {
    if (!touched && field === "" && fields.length === 0) return;
    fields.push(field);
    rows.push({ fields, line: rowLine });
    fields = [];
    field = "";
    touched = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;

    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
        continue;
      }
      if (char === "\n") line += 1;
      field += char;
      continue;
    }

    if (char === '"') {
      quoted = true;
      touched = true;
      continue;
    }
    if (char === ",") {
      fields.push(field);
      field = "";
      touched = true;
      continue;
    }
    if (char === "\r") continue;
    if (char === "\n") {
      endRow();
      line += 1;
      rowLine = line;
      continue;
    }
    field += char;
    touched = true;
  }
  endRow();

  return rows;
}

/** Header cells, normalised so " Settlement ID " and "settlement_id" match. */
function headerKey(value: string): string {
  return value
    .replace(/^﻿/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

/**
 * Where each field we care about sits, or -1.
 *
 * `Object.hasOwn`, not `index[name]`, because the names come from a file
 * somebody uploaded: a column literally called `constructor` would otherwise
 * resolve to a function off the prototype.
 */
function locate(header: string[]): Record<keyof typeof COLUMNS, number> {
  const index: Record<string, number> = {};
  header.forEach((cell, position) => {
    const key = headerKey(cell);
    // First wins: a report with two `amount` columns reads the leftmost, which
    // is the one a human looking at the spreadsheet would read too.
    if (key && !Object.hasOwn(index, key)) index[key] = position;
  });

  const found = {} as Record<keyof typeof COLUMNS, number>;
  for (const [field, names] of Object.entries(COLUMNS) as Array<
    [keyof typeof COLUMNS, readonly string[]]
  >) {
    found[field] = names.reduce<number>(
      (position, name) => (position >= 0 ? position : Object.hasOwn(index, name) ? index[name]! : -1),
      -1,
    );
  }
  return found;
}

/**
 * A settlement timestamp, from any of the three shapes these reports use.
 *
 * `new Date("02-04-2026")` is 4 February in V8 — month first, the American
 * reading — so an Indian export written as DD-MM-YYYY lands two months out and
 * the row is reconciled against the wrong batch window. That one is matched
 * explicitly rather than handed to `Date`.
 */
export function parseSettledAt(value: string): Date | null {
  const text = value.trim();
  if (!text) return null;

  if (/^\d+$/.test(text)) {
    // Epoch. Razorpay's API sends seconds; a spreadsheet export sometimes
    // carries milliseconds.
    const digits = Number(text);
    if (!Number.isFinite(digits) || digits <= 0) return null;
    const date = new Date(text.length > 11 ? digits : digits * 1000);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (dmy) {
    const [, day, month, year, hour = "0", minute = "0", second = "0"] = dmy;
    const date = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
    if (Number.isNaN(date.getTime())) return null;
    /**
     * `new Date(2026, 12, 32)` is 1 February 2027, not an error, so `32-13-2026`
     * would otherwise parse clean and land the row two months out — the exact
     * wrong-batch-window failure this branch exists to prevent. Worse, the
     * settled dates set the payment window in `run-reconciliation`, so one
     * `99-99-2026` typo stretches the window to 2034 and reports every healthy
     * payment in between as missing at the gateway.
     *
     * Checked by round-trip, which is the only honest test that the fields came
     * back unchanged. An out-of-range hour or minute rolls the DAY over too, so
     * this catches those as well.
     */
    if (
      date.getFullYear() !== Number(year) ||
      date.getMonth() !== Number(month) - 1 ||
      date.getDate() !== Number(day)
    ) {
      return null;
    }
    return date;
  }

  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function cell(fields: string[], position: number): string {
  if (position < 0 || position >= fields.length) return "";
  return fields[position]!.trim();
}

/** An amount, or the reason it is not one. Never a float. */
function amountOf(raw: string): { value: Money } | { problem: string } {
  if (!raw) return { problem: "no amount" };
  // Thousands separators and a currency symbol are what a spreadsheet adds when
  // somebody opens the file and saves it again. Stripped before `toMoney`,
  // which would otherwise refuse the row — and refusing is right for "1.2.3"
  // but wrong for "₹1,200.00".
  const cleaned = raw.replace(/[₹$,\s]/g, "");
  try {
    return { value: round(toMoney(cleaned)) };
  } catch {
    return { problem: `not an amount: ${raw}` };
  }
}

/**
 * Parse a settlement report.
 *
 * Tolerant of a missing optional column (fee, tax, currency, order id, type)
 * and of a short row, which is how a spreadsheet writes trailing empty
 * columns. Intolerant of a row with MORE fields than the header declares: that
 * means a quote is unbalanced somewhere above, so the values have shifted
 * sideways and the amounts no longer belong to the ids beside them.
 */
export function parseSettlementReport(text: string): SettlementImport {
  const rows = splitRows(text ?? "");
  const empty: SettlementImport = { lines: [], errors: [], ignored: [], rows: 0 };
  if (rows.length === 0) {
    return { ...empty, errors: [{ line: 1, raw: "", problem: "The report is empty." }] };
  }

  const header = rows[0]!;
  const at = locate(header.fields);
  const missing = REQUIRED.filter((field) => at[field] < 0);
  if (missing.length > 0) {
    return {
      ...empty,
      errors: [
        {
          line: header.line,
          raw: header.fields.join(",").slice(0, 200),
          problem: `The header has no ${missing
            .map((field) => COLUMNS[field][0])
            .join(" and no ")} column, so this is not a settlement report.`,
        },
      ],
    };
  }

  const out: SettlementImport = { lines: [], errors: [], ignored: [], rows: 0 };

  for (const row of rows.slice(1)) {
    out.rows += 1;
    const raw = row.fields.join(",").slice(0, 200);
    const fail = (problem: string) => out.errors.push({ line: row.line, raw, problem });

    if (row.fields.length > header.fields.length) {
      fail(
        `${row.fields.length} fields where the header declares ${header.fields.length} — an unbalanced quote has shifted the columns.`,
      );
      continue;
    }

    const type = cell(row.fields, at.type).toLowerCase();
    if (!PAYMENT_TYPES.has(type)) {
      out.ignored.push({ line: row.line, type });
      continue;
    }

    const settlementRef = cell(row.fields, at.settlementRef);
    if (!settlementRef) {
      fail("no settlement id, so this row cannot be tied to a batch.");
      continue;
    }

    const gatewayPaymentId = cell(row.fields, at.gatewayPaymentId) || null;
    const orderId = cell(row.fields, at.orderId) || null;
    if (!gatewayPaymentId && !orderId) {
      // Without one of the two there is nothing to match on, so the row would
      // enter the queue as a permanent mismatch nobody can resolve.
      fail("neither a payment id nor an order id, so it can never be matched.");
      continue;
    }

    const amount = amountOf(cell(row.fields, at.amount));
    if ("problem" in amount) {
      fail(amount.problem);
      continue;
    }

    const settledAt = parseSettledAt(cell(row.fields, at.settledAt));
    if (!settledAt) {
      fail(`not a date: ${cell(row.fields, at.settledAt) || "(blank)"}`);
      continue;
    }

    // Fee and tax are optional and informational — they are not compared, so a
    // junk value here must not cost us the line. It is recorded as zero and the
    // row still reconciles.
    const fee = amountOf(cell(row.fields, at.fee));
    const tax = amountOf(cell(row.fields, at.tax));

    out.lines.push({
      settlementRef,
      gatewayPaymentId,
      orderId,
      amount: amount.value,
      fee: "value" in fee ? fee.value : round(toMoney(0)),
      tax: "value" in tax ? tax.value : round(toMoney(0)),
      settledAt,
      currency: cell(row.fields, at.currency).toUpperCase() || "INR",
    });
  }

  return out;
}

/**
 * Paise to rupees.
 *
 * Razorpay's API talks in paise (`200000` is ₹2,000.00) while the dashboard CSV
 * is already in rupees, so exactly one of the two paths needs this and getting
 * it the wrong way round makes every single line mismatch by a factor of a
 * hundred. Decimal division, not `/ 100`: dividing a float by 100 reintroduces
 * the representation error the whole module exists to avoid.
 */
export function fromPaise(value: unknown): Money {
  return round(toMoney(value).dividedBy(100));
}

/** One item of Razorpay's combined recon report, as the API returns it. */
export type RazorpayReconItem = {
  entity_id?: string | null;
  type?: string | null;
  payment_id?: string | null;
  order_id?: string | null;
  amount?: number | string | null;
  fee?: number | string | null;
  tax?: number | string | null;
  currency?: string | null;
  settled_at?: number | string | null;
  settlement_id?: string | null;
};

/**
 * One recon item as a settlement line, or null when it is not a payment.
 *
 * Returns null rather than throwing so the caller can count what it skipped:
 * the same "never silently drop" rule the CSV path follows.
 */
export function settlementLineFromRecon(item: RazorpayReconItem): SettlementLine | null {
  const type = (item.type ?? "").toLowerCase();
  if (!PAYMENT_TYPES.has(type)) return null;

  const settlementRef = (item.settlement_id ?? "").trim();
  // `entity_id` is the payment id on a payment row; `payment_id` is only set on
  // a refund row, so it is the fallback rather than the first choice.
  const gatewayPaymentId = (item.entity_id ?? item.payment_id ?? "").trim() || null;
  const orderId = (item.order_id ?? "").trim() || null;
  if (!settlementRef || (!gatewayPaymentId && !orderId)) return null;

  const settledAt = parseSettledAt(String(item.settled_at ?? ""));
  if (!settledAt) return null;

  let amount: Money;
  try {
    amount = fromPaise(item.amount);
  } catch {
    return null;
  }

  return {
    settlementRef,
    gatewayPaymentId,
    orderId,
    amount,
    fee: safePaise(item.fee),
    tax: safePaise(item.tax),
    settledAt,
    currency: (item.currency ?? "INR").toUpperCase(),
  };
}

/** Fee and tax are informational; a missing one must not cost us the line. */
function safePaise(value: unknown): Money {
  try {
    return fromPaise(value ?? 0);
  } catch {
    return round(toMoney(0));
  }
}

/**
 * Which month to pull.
 *
 * Razorpay's recon report is addressed by year and month, so there is no "since
 * I last ran" to ask for — and that is fine, because re-importing is a no-op.
 * The default is the current month in Asia/Kolkata rather than UTC: for five
 * and a half hours every day those two disagree about the date, and on the
 * first of the month they disagree about which month to reconcile.
 */
export function resolvePeriod(
  year: string | null,
  month: string | null,
  day: string | null,
  now: Date = new Date(),
): { year: number; month: number; day?: number } | { error: string } {
  // `formatToParts`, not `format().split("-")`: the parts are named, so this
  // cannot silently read a day as a month if the locale ever orders them
  // differently.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const partOf = (type: "year" | "month") => Number(parts.find((part) => part.type === type)?.value);

  const resolvedYear = year ? Number(year) : partOf("year");
  const resolvedMonth = month ? Number(month) : partOf("month");
  const resolvedDay = day ? Number(day) : undefined;

  if (!Number.isInteger(resolvedYear) || resolvedYear < 2015 || resolvedYear > 2100) {
    return { error: "year must be a four-digit year." };
  }
  if (!Number.isInteger(resolvedMonth) || resolvedMonth < 1 || resolvedMonth > 12) {
    return { error: "month must be 1-12." };
  }
  if (resolvedDay !== undefined && (!Number.isInteger(resolvedDay) || resolvedDay < 1 || resolvedDay > 31)) {
    return { error: "day must be 1-31." };
  }

  return resolvedDay === undefined
    ? { year: resolvedYear, month: resolvedMonth }
    : { year: resolvedYear, month: resolvedMonth, day: resolvedDay };
}

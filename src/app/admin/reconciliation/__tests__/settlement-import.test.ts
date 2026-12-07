import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { toMoney } from "@/lib/money/decimal";
import { reconcile, type LocalPayment } from "@/lib/money/reconcile";
import {
  fromPaise,
  parseSettledAt,
  parseSettlementReport,
  settlementLineFromRecon,
} from "@/lib/money/settlement-import";

/**
 * Reading a settlement report.
 *
 * The fixture is a real-shaped batch rather than one tidy row, because every
 * property worth testing here is a property of the messy rows:
 *
 *   - a quoted field containing a comma (and a thousands separator inside it);
 *   - a quoted field containing a NEWLINE, which shifts every line number after
 *     it — the thing a line-at-a-time parser gets silently wrong;
 *   - a missing optional column, as a short row;
 *   - an unparseable amount and an unparseable date, which must be COLLECTED,
 *     because a parser that drops them produces a reconciliation that balances
 *     by having thrown away the rows that disagreed;
 *   - a refund line, which is not a payment and must not be compared against
 *     one;
 *   - DD-MM-YYYY, which `new Date()` reads as MM-DD-YYYY and lands two months
 *     out.
 *
 * Every figure below is computed by hand in a comment. Re-deriving the totals
 * with the code under test would assert only that it agrees with itself.
 */

/** Columns in the order Razorpay's settlement export puts them. */
const REPORT = [
  "settlement_id,entity_id,type,order_id,amount,settled_at,fee,tax,currency,notes",
  // 12,000.00 — the quotes hold both a thousands separator and a comma in notes.
  'setl_PA1,pay_A1,payment,order_A1,"12,000.00",2026-11-09,283.20,50.98,INR,"Sharma, Priya — IB HL Physics"',
  // DD-MM-YYYY: 9 November, not 11 September.
  "setl_PA1,pay_B2,payment,order_B2,8500.50,09-11-2026,200.69,36.12,INR,Monthly package",
  // A refund. Read fine, compared against nothing.
  "setl_PA1,rfnd_C3,refund,order_C3,1500.00,2026-11-09,0,0,INR,Refund of order_C3",
  // Epoch seconds, and no order id — a missing optional field.
  "setl_PA1,pay_D4,payment,,4999.00,1794182400,118.00,21.24,INR,",
  // Broken amount.
  "setl_PA1,pay_E5,payment,order_E5,oops,2026-11-09,0,0,INR,Typed by hand",
  // Broken date.
  "setl_PA1,pay_F6,payment,order_F6,2000.00,not-a-date,0,0,INR,Exported wrong",
  // Short row: fee, tax, currency and notes columns are simply absent.
  "setl_PA1,pay_G7,payment,order_G7,750.25,2026-11-09",
  // No settlement reference at all.
  ",pay_H8,payment,order_H8,100.00,2026-11-09,0,0,INR,Not tied to a batch",
  // A quoted newline inside the last field.
  'setl_PA1,pay_I9,payment,order_I9,1000.00,2026-11-09,0,0,INR,"two lines\nin one field"',
].join("\n");

/** Every amount in a SettlementLine is a Decimal; this just prints one. */
const rupees = (value: unknown) => toMoney(value).toFixed(2);

const parsed = parseSettlementReport(REPORT);

describe("a realistic settlement report", () => {
  it("accounts for every row exactly once", () => {
    // 9 data rows: 5 payment lines, 3 broken, 1 refund.
    expect(parsed.rows).toBe(9);
    expect(parsed.lines).toHaveLength(5);
    expect(parsed.errors).toHaveLength(3);
    expect(parsed.ignored).toHaveLength(1);
    expect(parsed.lines.length + parsed.errors.length + parsed.ignored.length).toBe(parsed.rows);
  });

  it("reads a quoted field containing a comma as one field", () => {
    const first = parsed.lines[0]!;
    expect(first.gatewayPaymentId).toBe("pay_A1");
    // "12,000.00" survived the quotes and the separator.
    expect(rupees(first.amount)).toBe("12000.00");
    expect(rupees(first.fee)).toBe("283.20");
    expect(rupees(first.tax)).toBe("50.98");
  });

  it("reads DD-MM-YYYY as a day, not a month", () => {
    // `new Date("09-11-2026")` is 11 September. This row is 9 November.
    const second = parsed.lines[1]!;
    expect(second.settledAt.getMonth()).toBe(10);
    expect(second.settledAt.getDate()).toBe(9);
  });

  it("reads epoch seconds", () => {
    const fourth = parsed.lines.find((line) => line.gatewayPaymentId === "pay_D4")!;
    // 1794182400 = 2026-01-01T00:00:00Z (1767225600) + 312 days.
    expect(fourth.settledAt.toISOString()).toBe("2026-11-09T00:00:00.000Z");
    // The order id column was empty; the payment id is enough to match on.
    expect(fourth.orderId).toBeNull();
  });

  it("tolerates a short row, defaulting the optional columns", () => {
    const short = parsed.lines.find((line) => line.gatewayPaymentId === "pay_G7")!;
    expect(rupees(short.amount)).toBe("750.25");
    expect(rupees(short.fee)).toBe("0.00");
    expect(short.currency).toBe("INR");
  });

  it("keeps a quoted newline inside its field and keeps counting lines", () => {
    expect(parsed.lines.some((line) => line.gatewayPaymentId === "pay_I9")).toBe(true);
    // The embedded newline is on data line 10; nothing after it was lost.
    expect(parsed.lines).toHaveLength(5);
  });

  it("collects a broken row with its line number instead of dropping it", () => {
    const problems = parsed.errors.map((error) => `${error.line}:${error.problem}`);
    // Header is line 1, so the broken amount is on line 6, the broken date on
    // 7, and the row with no settlement reference on 9.
    expect(problems[0]).toMatch(/^6:not an amount: oops$/);
    expect(problems[1]).toMatch(/^7:not a date: not-a-date$/);
    expect(problems[2]).toMatch(/^9:no settlement id/);
  });

  it("sets a refund aside rather than comparing it to a payment", () => {
    expect(parsed.ignored).toEqual([{ line: 4, type: "refund" }]);
  });
});

describe("a report that is not one", () => {
  it("says which column is missing rather than reporting zero lines", () => {
    const result = parseSettlementReport("order_id,status\norder_A1,paid");
    expect(result.lines).toEqual([]);
    expect(result.errors[0]!.problem).toMatch(/no settlement_id/);
  });

  it("refuses an empty file in words", () => {
    expect(parseSettlementReport("").errors[0]!.problem).toMatch(/empty/);
  });

  it("flags a row with more fields than the header, because the columns have shifted", () => {
    const result = parseSettlementReport(
      ["settlement_id,amount,settled_at", "setl_1,100.00,2026-11-09,extra"].join("\n"),
    );
    expect(result.lines).toEqual([]);
    expect(result.errors[0]!.problem).toMatch(/unbalanced quote/);
  });

  it("treats every row as a payment when the export has no type column", () => {
    // A dashboard export without `type` must not ignore the whole file — that
    // would be a clean-looking reconciliation of nothing at all.
    const result = parseSettlementReport(
      ["settlement_id,payment_id,amount,settled_at", "setl_1,pay_1,100.00,2026-11-09"].join("\n"),
    );
    expect(result.lines).toHaveLength(1);
    expect(result.ignored).toEqual([]);
  });

  it("survives CRLF, which is what a file saved on Windows contains", () => {
    const result = parseSettlementReport(
      "settlement_id,payment_id,amount,settled_at\r\nsetl_1,pay_1,100.00,2026-11-09\r\n",
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]!.currency).toBe("INR");
  });
});

describe("parseSettledAt", () => {
  it("returns null rather than an Invalid Date", () => {
    expect(parseSettledAt("")).toBeNull();
    expect(parseSettledAt("whenever")).toBeNull();
  });

  it("reads milliseconds as well as seconds", () => {
    expect(parseSettledAt("1794182400000")!.toISOString()).toBe("2026-11-09T00:00:00.000Z");
  });

  it("refuses an out-of-range day or month rather than rolling it over", () => {
    // `new Date(2026, 12, 32)` is 1 February 2027 — a valid Date, not an error —
    // so these parsed clean and landed the row in the wrong batch window. Worse,
    // the settled dates set the payment window for the whole run, so one
    // `99-99-2026` stretched it to 2034 and flooded the queue.
    expect(parseSettledAt("32-13-2026")).toBeNull();
    expect(parseSettledAt("99-99-2026")).toBeNull();
    expect(parseSettledAt("00-00-2026")).toBeNull();
    expect(parseSettledAt("31-02-2026")).toBeNull();
    // An hour past 23 rolls the day over too, which the same check catches.
    expect(parseSettledAt("09-11-2026 25:00")).toBeNull();
    // And the real thing still parses.
    expect(parseSettledAt("09-11-2026 14:30")!.getDate()).toBe(9);
  });
});

describe("the gateway's API, which talks in paise", () => {
  it("converts without a float step", () => {
    // 200000 paise = ₹2,000.00
    expect(fromPaise(200000).toFixed(2)).toBe("2000.00");
    // 1 paisa must not become 0.010000000000000002
    expect(fromPaise(1).toFixed(2)).toBe("0.01");
    expect(fromPaise("1234567").toFixed(2)).toBe("12345.67");
  });

  it("maps a recon item to a settlement line", () => {
    const line = settlementLineFromRecon({
      entity_id: "pay_A1",
      type: "payment",
      order_id: "order_A1",
      amount: 1200000,
      fee: 28320,
      tax: 5098,
      currency: "inr",
      settled_at: 1794182400,
      settlement_id: "setl_PA1",
    })!;
    expect(line.gatewayPaymentId).toBe("pay_A1");
    // 1200000 paise = ₹12,000.00
    expect(rupees(line.amount)).toBe("12000.00");
    expect(line.currency).toBe("INR");
  });

  it("returns null for a refund rather than inventing a payment line", () => {
    expect(
      settlementLineFromRecon({
        entity_id: "rfnd_C3",
        type: "refund",
        amount: 150000,
        settled_at: 1794182400,
        settlement_id: "setl_PA1",
      }),
    ).toBeNull();
  });
});

/**
 * Parser and comparator together, which is the only shape that proves the
 * import is worth anything: the file reconciles against our rows.
 */
describe("the parsed report against our payments", () => {
  function payment(overrides: Partial<LocalPayment> & { id: string }): LocalPayment {
    return { orderId: null, gatewayPaymentId: null, amount: "0.00", status: "paid", ...overrides };
  }

  const ours = [
    payment({ id: "p1", gatewayPaymentId: "pay_A1", orderId: "order_A1", amount: "12000.00" }),
    payment({ id: "p2", gatewayPaymentId: "pay_B2", orderId: "order_B2", amount: "8500.50" }),
    payment({ id: "p4", gatewayPaymentId: "pay_D4", orderId: "order_D4", amount: "4999.00" }),
    payment({ id: "p7", gatewayPaymentId: "pay_G7", orderId: "order_G7", amount: "750.25" }),
    payment({ id: "p9", gatewayPaymentId: "pay_I9", orderId: "order_I9", amount: "1000.00" }),
  ];

  it("reconciles clean when both sides agree", () => {
    const result = reconcile({ settlements: parsed.lines, payments: ours });
    expect(result.clean).toBe(true);
    expect(result.matched).toBe(5);
    // 12000.00 + 8500.50 + 4999.00 + 750.25 + 1000.00 = 27249.75
    expect(result.gatewayTotal.toFixed(2)).toBe("27249.75");
    expect(result.localTotal.toFixed(2)).toBe("27249.75");
  });

  it("finds exactly one mismatch when one amount is wrong", () => {
    const seeded = ours.map((row) => (row.id === "p2" ? { ...row, amount: "8500.00" } : row));
    const result = reconcile({ settlements: parsed.lines, payments: seeded });
    expect(result.mismatches).toHaveLength(1);
    const [mismatch] = result.mismatches;
    expect(mismatch!.matchStatus).toBe("amount_mismatch");
    // 8500.50 settled, 8500.00 recorded — fifty paise, and it is still a
    // mismatch, because the tolerance defaults to zero.
    expect(mismatch!.difference.toFixed(2)).toBe("0.50");
  });
});

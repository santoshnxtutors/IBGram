import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { MONEY_FIELDS, isMoneyKey, moneyCapabilityFor, redactMoney } from "../money-fields";

/**
 * The money list is only as good as its last read of the schema. This reads
 * `schema.prisma` itself, so a migration that adds `Invoice.discountAmount`
 * fails here until somebody decides, in writing, whether it is money.
 *
 * Deliberately its own word list rather than `isMoneyKey`: a column both of
 * them missed would otherwise pass.
 */

type Field = { name: string; type: string };

function parseSchema(source: string): Map<string, Field[]> {
  const models = new Map<string, Field[]>();
  let current: Field[] | null = null;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    const opened = /^model\s+(\w+)\s*\{/.exec(line);
    if (opened) {
      current = [];
      models.set(opened[1]!, current);
      continue;
    }
    if (line.startsWith("}")) {
      current = null;
      continue;
    }
    if (!current || !line || line.startsWith("//") || line.startsWith("@@")) continue;
    const field = /^(\w+)\s+(\w+)/.exec(line);
    if (field) current.push({ name: field[1]!, type: field[2]! });
  }
  return models;
}

const SCHEMA = parseSchema(readFileSync(path.join(process.cwd(), "database/prisma/schema.prisma"), "utf8"));

/** Whole camelCase words, so `feedback` is not a fee and `groupId` is not UPI. */
const LOOKS_LIKE_MONEY =
  /^(amounts?|prices?|rates?|fees?|commissions?|payouts?|balances?|salary|salaries|bank|ifsc|upi|gateway|compensation|totals?|refunds?|tax|debit|credit)$/i;

function looksLikeMoney(model: string, field: Field): boolean {
  if (field.type === "Decimal") return true;
  if (model === "Lead" && field.name === "value") return true;
  return field.name.split(/(?<=[a-z0-9])(?=[A-Z])/).some((word) => LOOKS_LIKE_MONEY.test(word));
}

/** Columns that look like money and are not, each with the reason. */
const EXCUSED: Record<string, string> = {
  "TutorProfile.successRate": "Share of a tutor's students who reached their target grade: a percentage, not money.",
  "CsvImport.totalRows": "How many rows an import file held: a count.",
  "BulkOperation.totalRows": "How many records a bulk action touched: a count.",
  "TuitionPackage.sessionsTotal": "How many sessions a package holds: a count. Its price is ratePerSession.",
};

describe("MONEY_FIELDS against schema.prisma", () => {
  it("reads the schema it is checked against", () => {
    expect(SCHEMA.get("Payment")?.some((field) => field.name === "amount")).toBe(true);
  });

  it("lists or excuses every column that looks like money", () => {
    const unlisted: string[] = [];
    for (const [model, fields] of SCHEMA) {
      for (const field of fields) {
        if (!looksLikeMoney(model, field)) continue;
        const name = `${model}.${field.name}`;
        if (MONEY_FIELDS[model]?.includes(field.name) || EXCUSED[name]) continue;
        unlisted.push(name);
      }
    }
    expect(unlisted, "add these to MONEY_FIELDS, or to EXCUSED with a reason").toEqual([]);
  });

  it("names only real columns, so a rename cannot leave a dead entry", () => {
    const missing = Object.entries(MONEY_FIELDS).flatMap(([model, names]) =>
      names
        .filter((name) => !SCHEMA.get(model)?.some((field) => field.name === name))
        .map((name) => `${model}.${name}`),
    );
    const staleExcuses = Object.keys(EXCUSED).filter((name) => {
      const [model, field] = name.split(".");
      return !SCHEMA.get(model!)?.some((column) => column.name === field);
    });
    expect([...missing, ...staleExcuses]).toEqual([]);
  });
});

describe("redactMoney", () => {
  it("removes money keys at any depth and keeps everything else", () => {
    const after = {
      displayName: "Asha R",
      hourlyRate: "1800.00",
      currency: "INR",
      bankAccount: { ifsc: "HDFC0001", accountMask: "XXXX1234" },
      payments: [{ id: "pay-1", status: "paid", amount: "12000.00", gatewayPaymentId: "pay_ABC" }],
    };
    expect(redactMoney(after, "Tutor")).toEqual({
      displayName: "Asha R",
      currency: "INR",
      payments: [{ id: "pay-1", status: "paid" }],
    });
  });

  it("catches the metadata names finance actions write", () => {
    const metadata = {
      net: "4200.00",
      sessionCount: 3,
      tutorShare: "900.00",
      tutorPayable: "900.00",
      topUpValue: "6000.00",
      remainingBefore: "1200.00",
      fromCommission: "300.00",
      method: "bank",
    };
    expect(redactMoney(metadata)).toEqual({ sessionCount: 3, method: "bank" });
  });

  it("drops a tutor's per-class pay from an attendance mark, but not a month name", () => {
    const mark = {
      explanation: "Both present; one session used.",
      rate: "1200.00",
      tutorEarns: "1200.00",
      earningsDelta: "1200.00",
      consumeDelta: 1,
      commission: "240.00",
      currency: "INR",
    };
    expect(redactMoney(mark, "TeachingSession")).toEqual({
      explanation: "Both present; one session used.",
      consumeDelta: 1,
      currency: "INR",
    });
    expect(isMoneyKey("earnedForMonth", "TutorSubscription")).toBe(false);
  });

  it("reads snake_case gateway payloads too", () => {
    const payload = { id: "evt_1", amount_refunded: 500, bank: "HDFC", vpa: "asha@upi", fee: 12, status: "captured" };
    expect(redactMoney(payload)).toEqual({ id: "evt_1", status: "captured" });
  });

  it("treats a generic name as money only on the model it is money for", () => {
    expect(redactMoney({ value: "50000", stage: "won" }, "Lead")).toEqual({ stage: "won" });
    expect(redactMoney({ value: "5000", sessions: 4 }, "TuitionPackage")).toEqual({ sessions: 4 });
    expect(redactMoney({ value: "dark", key: "theme" }, "SiteSetting")).toEqual({ value: "dark", key: "theme" });
    expect(redactMoney({ reference: "UTR123", status: "paid" }, "Payout")).toEqual({ status: "paid" });
    expect(redactMoney({ percentage: "20", scope: "global" }, "CommissionRule")).toEqual({ scope: "global" });
  });

  it("does not take feedback for a fee or a group for UPI", () => {
    const row = { feedback: "Great", groupId: "g1", generatedAt: "2026-12-01", totalRows: 40 };
    expect(redactMoney(row)).toEqual(row);
  });

  it("copies rather than edits, and leaves non-JSON values alone", () => {
    const at = new Date("2026-12-01T00:00:00.000Z");
    const stored = { amount: "10.00", at, nested: { fee: 1, ok: true } };
    const redacted = redactMoney(stored);
    expect(redacted).toEqual({ at, nested: { ok: true } });
    expect(redacted.at).toBe(at);
    expect(stored).toEqual({ amount: "10.00", at, nested: { fee: 1, ok: true } });
    expect(redactMoney(null)).toBeNull();
    expect(redactMoney("₹500")).toBe("₹500");
  });

  it("keeps a stored __proto__ key an own key", () => {
    const stored = JSON.parse('{"__proto__": {"amount": 5, "polluted": true}, "id": "x"}') as Record<string, unknown>;
    const redacted = redactMoney(stored) as Record<string, unknown>;
    expect(Object.getPrototypeOf(redacted)).toBe(Object.prototype);
    expect(Object.hasOwn(redacted, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("moneyCapabilityFor", () => {
  it("opens rates with money.rates and every other figure with money.view", () => {
    expect(moneyCapabilityFor("hourlyRate", "Tutor")).toBe("money.rates");
    expect(moneyCapabilityFor("ratePerSession", "TuitionPackage")).toBe("money.rates");
    expect(moneyCapabilityFor("amount", "Payment")).toBe("money.view");
    expect(moneyCapabilityFor("payoutUpiId", "Tutor")).toBe("money.view");
    expect(moneyCapabilityFor("displayName", "Tutor")).toBeNull();
    expect(isMoneyKey("currency", "Payment")).toBe(false);
  });
});

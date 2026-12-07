import { describe, expect, it } from "vitest";

import { describeResult, reconcile, type LocalPayment, type SettlementLine } from "../reconcile";

/**
 * Razorpay's settlement report against our ledger.
 *
 * The spec asks for exactly two cases: "a known settlement fixture produces
 * zero mismatches; a seeded discrepancy produces exactly one." Both are below,
 * built as a realistic batch rather than a single row.
 *
 * The property that earns the rest of this file is **both directions**. The
 * two interesting failures point opposite ways:
 *
 *   - the gateway settled money we have no record of (a webhook was lost);
 *   - we recorded a payment that never settled (we marked a failure as paid).
 *
 * A reconciler that walks only the settlement report finds the first and never
 * the second, and the second is the one that overstates revenue.
 */

const SETTLED = new Date("2026-04-02T06:00:00Z");

function line(overrides: Partial<SettlementLine> & { gatewayPaymentId: string }): SettlementLine {
  return {
    settlementRef: "setl_001",
    orderId: null,
    amount: "1000.00",
    settledAt: SETTLED,
    ...overrides,
  };
}

function payment(overrides: Partial<LocalPayment> & { id: string }): LocalPayment {
  return {
    orderId: null,
    gatewayPaymentId: null,
    amount: "1000.00",
    status: "paid",
    ...overrides,
  };
}

/** A clean batch: four payments, four settlement lines, all agreeing. */
const CLEAN = {
  settlements: [
    line({ gatewayPaymentId: "pay_a", amount: "1500.00" }),
    line({ gatewayPaymentId: "pay_b", amount: "2000.00" }),
    line({ gatewayPaymentId: "pay_c", amount: "999.99" }),
    line({ gatewayPaymentId: "pay_d", amount: "4500.50" }),
  ],
  payments: [
    payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1500.00" }),
    payment({ id: "p2", gatewayPaymentId: "pay_b", amount: "2000.00" }),
    payment({ id: "p3", gatewayPaymentId: "pay_c", amount: "999.99" }),
    payment({ id: "p4", gatewayPaymentId: "pay_d", amount: "4500.50" }),
  ],
};

describe("a known settlement fixture", () => {
  it("produces zero mismatches", () => {
    const result = reconcile(CLEAN);
    expect(result.mismatches).toEqual([]);
    expect(result.clean).toBe(true);
    expect(result.matched).toBe(4);
  });

  it("totals both sides exactly", () => {
    // 1500.00 + 2000.00 = 3500.00
    //          + 999.99 = 4499.99
    //         + 4500.50 = 9000.49
    const result = reconcile(CLEAN);
    expect(result.gatewayTotal.toFixed(2)).toBe("9000.49");
    expect(result.localTotal.toFixed(2)).toBe("9000.49");
  });

  it("says so in words", () => {
    expect(describeResult(reconcile(CLEAN))).toMatch(/4 settlement lines reconciled with no mismatches/);
  });
});

describe("a seeded discrepancy", () => {
  it("produces exactly one mismatch when an amount differs", () => {
    const result = reconcile({
      ...CLEAN,
      payments: CLEAN.payments.map((p) => (p.id === "p2" ? { ...p, amount: "1900.00" } : p)),
    });

    expect(result.mismatches).toHaveLength(1);
    const [mismatch] = result.mismatches;
    expect(mismatch!.matchStatus).toBe("amount_mismatch");
    expect(mismatch!.gatewayPaymentId).toBe("pay_b");
    // Gateway settled 2000.00, we recorded 1900.00 — they settled 100 more.
    expect(mismatch!.difference.toFixed(2)).toBe("100.00");
    expect(result.matched).toBe(3);
  });

  it("produces exactly one mismatch when a payment is missing locally", () => {
    // The webhook never landed: the gateway has a line we know nothing about.
    const result = reconcile({ ...CLEAN, payments: CLEAN.payments.filter((p) => p.id !== "p3") });

    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]!.matchStatus).toBe("missing_locally");
    expect(result.mismatches[0]!.gatewayAmount.toFixed(2)).toBe("999.99");
    expect(result.mismatches[0]!.localAmount.toFixed(2)).toBe("0.00");
  });

  it("produces exactly one mismatch when we recorded a payment that never settled", () => {
    // The direction a one-sided reconciler misses entirely.
    const result = reconcile({ ...CLEAN, settlements: CLEAN.settlements.filter((s) => s.gatewayPaymentId !== "pay_d") });

    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]!.matchStatus).toBe("missing_at_gateway");
    expect(result.mismatches[0]!.localPaymentId).toBe("p4");
    // Negative: we are claiming money the gateway has not sent.
    expect(result.mismatches[0]!.difference.toFixed(2)).toBe("-4500.50");
  });
});

describe("matching rules", () => {
  it("falls back to the order id when there is no gateway payment id", () => {
    const result = reconcile({
      settlements: [{ ...line({ gatewayPaymentId: "" }), gatewayPaymentId: null, orderId: "order_x" }],
      payments: [payment({ id: "p1", orderId: "order_x" })],
    });
    expect(result.clean).toBe(true);
  });

  it("matches a settlement line that carries only an order id to a payment that has both", () => {
    /**
     * Razorpay settlement lines sometimes name only the order. Preferring the
     * gateway id on each side produced `ord:...` for the line and `pay:...`
     * for the payment — two keys for the same money — so one lost payment
     * reported as missing on BOTH sides at once.
     */
    const result = reconcile({
      settlements: [{ ...line({ gatewayPaymentId: "" }), gatewayPaymentId: null, orderId: "order_z" }],
      payments: [payment({ id: "p1", orderId: "order_z", gatewayPaymentId: "pay_z" })],
    });
    expect(result.clean).toBe(true);
    expect(result.matched).toBe(1);
  });

  it("matches the other way round too", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "pay_z", orderId: "order_z" })],
      payments: [payment({ id: "p1", orderId: "order_z", gatewayPaymentId: null })],
    });
    expect(result.clean).toBe(true);
  });

  it("matches case-insensitively, because references are copied by hand", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "PAY_A" })],
      payments: [payment({ id: "p1", gatewayPaymentId: "pay_a" })],
    });
    expect(result.clean).toBe(true);
  });

  it("flags a paid payment that can never be matched at all", () => {
    // No gateway id and no order id: nothing could ever reconcile this row,
    // which is itself worth knowing rather than quietly ignoring.
    const result = reconcile({ settlements: [], payments: [payment({ id: "orphan" })] });
    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]!.note).toMatch(/can never be matched/);
  });

  it("ignores payments that are not claimed as paid", () => {
    // A pending payment has not happened yet. Flagging it would fill the
    // queue with noise and teach everybody to ignore it.
    const result = reconcile({
      settlements: [],
      payments: [
        payment({ id: "p1", gatewayPaymentId: "pay_x", status: "pending" }),
        payment({ id: "p2", gatewayPaymentId: "pay_y", status: "failed" }),
      ],
    });
    expect(result.mismatches).toEqual([]);
    expect(result.localTotal.toFixed(2)).toBe("0.00");
  });
});

describe("tolerance", () => {
  it("defaults to zero, so nothing is quietly swallowed", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "pay_a", amount: "1000.01" })],
      payments: [payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1000.00" })],
    });
    expect(result.mismatches).toHaveLength(1);
  });

  it("absorbs a rounding paisa when one is explicitly allowed", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "pay_a", amount: "1000.01" })],
      payments: [payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1000.00" })],
      tolerance: "0.01",
    });
    expect(result.clean).toBe(true);
  });

  it("still catches a difference larger than the tolerance", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "pay_a", amount: "1000.05" })],
      payments: [payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1000.00" })],
      tolerance: "0.01",
    });
    expect(result.mismatches).toHaveLength(1);
  });

  it("applies the tolerance in both directions", () => {
    const result = reconcile({
      settlements: [line({ gatewayPaymentId: "pay_a", amount: "999.99" })],
      payments: [payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1000.00" })],
      tolerance: "0.01",
    });
    expect(result.clean).toBe(true);
  });
});

describe("edge cases", () => {
  it("reconciles two empty sides as clean", () => {
    const result = reconcile({ settlements: [], payments: [] });
    expect(result.clean).toBe(true);
    expect(result.matched).toBe(0);
  });

  it("counts several problems of different kinds", () => {
    const result = reconcile({
      settlements: [
        line({ gatewayPaymentId: "pay_a", amount: "1500.00" }),
        line({ gatewayPaymentId: "pay_unknown", amount: "700.00" }),
      ],
      payments: [
        payment({ id: "p1", gatewayPaymentId: "pay_a", amount: "1400.00" }),
        payment({ id: "p2", gatewayPaymentId: "pay_never", amount: "300.00" }),
      ],
    });

    expect(result.mismatches).toHaveLength(3);
    const kinds = result.mismatches.map((m) => m.matchStatus).sort();
    expect(kinds).toEqual(["amount_mismatch", "missing_at_gateway", "missing_locally"]);
    expect(describeResult(result)).toMatch(/3 to resolve/);
  });

  it("is exact where floats would drift", () => {
    // Thirty 0.10 lines total 3.00. In IEEE-754 the sum is 2.9999999999999996
    // and every one of these would read as an amount mismatch.
    const settlements = Array.from({ length: 30 }, (_, i) =>
      line({ gatewayPaymentId: `pay_${i}`, amount: "0.10" }),
    );
    const payments = Array.from({ length: 30 }, (_, i) =>
      payment({ id: `p${i}`, gatewayPaymentId: `pay_${i}`, amount: "0.10" }),
    );
    const result = reconcile({ settlements, payments });
    expect(result.clean).toBe(true);
    expect(result.gatewayTotal.toFixed(2)).toBe("3.00");
  });
});

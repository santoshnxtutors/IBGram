import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * An invoice's tax taken out of the payment that paid it, through the real
 * ledger writers, on a small in-memory ledger.
 *
 * The payment was booked as commission and the tutor's share on its whole
 * amount, tax included, and `taxOut` moves the tax into `tax`. It has to price
 * the payment with the rule its booking used, city included. Priced with
 * another, commission and the tutor's share are left holding something other
 * than the split of the amount without the tax.
 *
 * 1,000.00 + 180.00 tax = 1,180.00 paid, to a Gurgaon tutor. The rules: 20%
 * everywhere, and 10% + 50.00 in Gurgaon, read first. By hand:
 *
 *   Gurgaon rule   on 1,180.00: 168.00 / 1,012.00   on 1,000.00: 150.00 / 850.00
 *   20% rule       on 1,180.00: 236.00 /   944.00   on 1,000.00: 200.00 / 800.00
 *
 * A card capture and the payments desk both book with the tutor's city
 * (`postPaymentToLedger`, `recordManualPaymentAction`, `markPaidAction`), as
 * the payout run pays. The desk's older bookings were priced without it, and
 * keep the split they were booked at.
 */

type Rec = Record<string, unknown>;
type Row = { account: string; debit: string; credit: string; refType: string; refId: string; txnId: string };

const { db, state } = vi.hoisted(() => {
  const state = { ledger: [] as Row[], payment: {} as Rec, invoice: {} as Rec };
  const matches = (row: Rec, where: Rec) => Object.entries(where).every(([key, value]) => row[key] === value);
  const db = {
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
    commissionRule: { findMany: vi.fn() },
    tutorLocation: { findFirst: vi.fn(async () => ({ citySlug: "gurgaon" })) },
    tutor: { findUnique: vi.fn(async () => ({ id: "tut_1", displayName: "Asha R" })) },
    user: { findFirst: vi.fn(async () => null) },
    familyMember: { findMany: vi.fn(async () => []) },
    tuitionPackage: { findFirst: vi.fn(async () => null) },
    auditLog: { create: vi.fn(async () => ({})), findFirst: vi.fn(async () => null) },
    payment: {
      findUnique: vi.fn(async ({ where }: { where: Rec }) => (matches(state.payment, where) ? { ...state.payment } : null)),
      // Mark paid (offline)'s choice: the family's usable payments are not what is tested here.
      findFirst: vi.fn(async ({ where }: { where: Rec }) =>
        state.payment.id === where.id && state.payment.status === "paid" ? { ...state.payment } : null,
      ),
      create: vi.fn(async ({ data }: { data: Rec }) => {
        state.payment = { id: "pay_desk", createdAt: new Date(), gatewayPaymentId: null, payerUserId: null, ...data };
        return { ...state.payment };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        if (state.payment.id !== where.id || state.payment.status === "paid") return { count: 0 };
        Object.assign(state.payment, data);
        return { count: 1 };
      }),
    },
    invoice: {
      findFirst: vi.fn(async ({ where }: { where: Rec }) => (matches(state.invoice, where) ? { ...state.invoice } : null)),
      findMany: vi.fn(async ({ where }: { where: Rec }) => (matches(state.invoice, where) ? [{ ...state.invoice }] : [])),
      findUnique: vi.fn(async ({ where }: { where: Rec }) => (matches(state.invoice, where) ? { ...state.invoice } : null)),
      updateMany: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        if (!matches(state.invoice, where)) return { count: 0 };
        Object.assign(state.invoice, data);
        return { count: 1 };
      }),
    },
    ledgerEntry: {
      count: vi.fn(async ({ where }: { where: Rec }) => state.ledger.filter((row) => matches(row, where)).length),
      createMany: vi.fn(async ({ data }: { data: Row[] }) => {
        state.ledger.push(...data);
        return { count: data.length };
      }),
      findMany: vi.fn(async ({ where, take }: { where: Rec; take?: number }) =>
        state.ledger.filter((row) => matches(row, where)).slice(0, take),
      ),
    },
  };
  return { db, state };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  AuditRequiredError: class extends Error {},
}));
vi.mock("../access", () => ({
  requireConfirmed: async () => ({ staffId: "staff_1", userId: "user_staff" }),
  requireCapability: async () => ({ staffId: "staff_1", userId: "user_staff" }),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("../work", () => ({ isPlaceholderStaffId: (id: string) => id.startsWith("env:") }));
vi.mock("@/lib/razorpay", () => ({ razorpay: vi.fn(), syncPayment: vi.fn(), ORDER_ID_RE: /^[\w-]{3,45}$/ }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("@/lib/notifications/templates", () => ({ renderTemplate: vi.fn() }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn(), escalationRecipients: vi.fn() }));
vi.mock("@/lib/student/payments", () => ({ isMissingSchema: () => false }));

const { recordPayment, toStoredEntries } = await import("@/lib/money/ledger");
const { postPaymentToLedger } = await import("@/lib/money/post-payment");
const { settleInvoicePayment } = await import("@/lib/student/invoice-payment");
const { markPaidAction, recordManualPaymentAction } = await import("../payment-actions");
const { markInvoicePaidOfflineAction } = await import("../invoice-actions");

const REASON = "NEFT N221104471 landed on 9 Dec, ticket 412";
const PAID_AT = new Date("2026-12-09T05:00:00Z");

function rule(id: string, scope: string, refId: string | null, percentage: string, flatFee: string | null, priority: number) {
  return {
    id,
    scope,
    refId,
    percentage: new Prisma.Decimal(percentage),
    flatFee: flatFee === null ? null : new Prisma.Decimal(flatFee),
    appliesTo: "tuition",
    priority,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
    effectiveTo: null,
    enabled: true,
  };
}

/** Each account's credits less its debits: cash, a debit, reads negative. */
function balances(): Record<string, string> {
  const sums = new Map<string, Prisma.Decimal>();
  for (const row of state.ledger) {
    sums.set(row.account, (sums.get(row.account) ?? new Prisma.Decimal(0)).plus(row.credit).minus(row.debit));
  }
  return Object.fromEntries([...sums].map(([account, sum]) => [account, sum.toFixed(2)]));
}

/** The tax group's lines, as `taxOut` wrote them. */
function taxGroup() {
  return state.ledger
    .filter((row) => row.refType === "Invoice")
    .map(({ account, debit, credit }) => ({ account, debit, credit }));
}

beforeEach(() => {
  state.ledger = [];
  state.payment = {};
  state.invoice = {
    id: "inv_1",
    number: "INV-2026-000123",
    kind: "tuition",
    packageId: null,
    status: "issued",
    amount: new Prisma.Decimal("1000.00"),
    tax: new Prisma.Decimal("180.00"),
    currency: "INR",
    studentId: "stu_1",
    payerUserId: null,
    tutorId: "tut_1",
    paymentId: null,
    payment: null,
  };
  db.commissionRule.findMany.mockResolvedValue([
    rule("rule_all", "global", null, "20", null, 100),
    rule("rule_gurgaon", "city", "gurgaon", "10", "50.00", 50),
  ]);
});

describe("an invoice's tax taken out of the payment that paid it", () => {
  /** A Pay now order on the invoice, captured by card or still open. */
  function order(id: string, captured: boolean) {
    state.payment = {
      id,
      orderId: `order_${id}`,
      status: captured ? "paid" : "created",
      amount: new Prisma.Decimal("1180.00"),
      currency: "INR",
      tutorId: "tut_1",
      paidAt: captured ? PAID_AT : null,
      createdAt: PAID_AT,
      gatewayPaymentId: captured ? "pay_RZP0001" : null,
      payerUserId: null,
      studentId: "stu_1",
      paymentMethod: captured ? "card" : null,
      note: "Invoice INV-2026-000123",
    };
    state.invoice.paymentId = id;
  }

  it("leaves a card capture's commission and tutor's share at the Gurgaon split of the 1,000.00", async () => {
    order("pay_card", true);

    await expect(postPaymentToLedger("pay_card")).resolves.toMatchObject({ posted: true, commission: "168.00" });
    await expect(settleInvoicePayment("order_pay_card")).resolves.toBe("settled");

    // 168.00 - 150.00 back from commission, the rest of the 180.00 from the tutor.
    expect(taxGroup()).toEqual([
      { account: "commission", debit: "18.00", credit: "0.00" },
      { account: "tutor_payable", debit: "162.00", credit: "0.00" },
      { account: "tax", debit: "0.00", credit: "180.00" },
    ]);
    expect(balances()).toEqual({ cash: "-1180.00", commission: "150.00", tutor_payable: "850.00", tax: "180.00" });
  });

  it("prices a capture settled before it is booked as its booking will be", async () => {
    order("pay_card", true);

    await expect(settleInvoicePayment("order_pay_card")).resolves.toBe("settled");
    await expect(postPaymentToLedger("pay_card")).resolves.toMatchObject({ posted: true, commission: "168.00" });

    expect(balances()).toEqual({ cash: "-1180.00", commission: "150.00", tutor_payable: "850.00", tax: "180.00" });
  });

  it("leaves an order marked paid on the payments desk at the Gurgaon split of the 1,000.00", async () => {
    order("pay_order", false);

    await expect(markPaidAction({ paymentId: "pay_order", reason: REASON })).resolves.toMatchObject({ ok: true });

    expect(state.invoice.status).toBe("paid");
    // Booked 168.00 / 1,012.00, as the card is: 18.00 back from commission.
    expect(taxGroup()).toEqual([
      { account: "commission", debit: "18.00", credit: "0.00" },
      { account: "tutor_payable", debit: "162.00", credit: "0.00" },
      { account: "tax", debit: "0.00", credit: "180.00" },
    ]);
    expect(balances()).toEqual({ cash: "-1180.00", commission: "150.00", tutor_payable: "850.00", tax: "180.00" });
  });

  it("leaves a transfer the desk booked before it priced by city at the 20% split it was booked at", async () => {
    const booked = new Date("2026-11-20T05:00:00Z");
    state.payment = {
      id: "pay_old",
      orderId: "manual_old",
      status: "paid",
      amount: new Prisma.Decimal("1180.00"),
      currency: "INR",
      tutorId: "tut_1",
      paidAt: booked,
      createdAt: booked,
      gatewayPaymentId: null,
      payerUserId: null,
      studentId: "stu_1",
      paymentMethod: "bank_transfer",
      bankReference: "NEFT N221104470",
    };
    // 20% of 1,180.00, no city: 236.00 / 944.00.
    state.ledger.push(
      ...toStoredEntries(
        recordPayment({
          txnId: "payment:pay_old",
          paymentId: "pay_old",
          gross: "1180.00",
          commission: "236.00",
          currency: "INR",
          entryDate: booked,
        }),
      ),
    );

    const form = new FormData();
    form.append("id", "inv_1");
    form.append("paymentId", "pay_old");
    form.append("reason", REASON);
    await expect(markInvoicePaidOfflineAction(form)).resolves.toMatchObject({ ok: true });

    // 236.00 - 200.00 back from commission, the rest of the 180.00 from the tutor.
    expect(taxGroup()).toEqual([
      { account: "commission", debit: "36.00", credit: "0.00" },
      { account: "tutor_payable", debit: "144.00", credit: "0.00" },
      { account: "tax", debit: "0.00", credit: "180.00" },
    ]);
    expect(balances()).toEqual({ cash: "-1180.00", commission: "200.00", tutor_payable: "800.00", tax: "180.00" });
  });

  it("leaves a recorded transfer marked against the invoice at the Gurgaon split of the 1,000.00", async () => {
    await expect(
      recordManualPaymentAction({
        amount: "1180.00",
        currency: "INR",
        method: "bank_transfer",
        reference: "NEFT N221104471",
        customerName: "Priya Menon",
        customerEmail: "priya@example.com",
        customerPhone: "+919876543210",
        tutorId: "tut_1",
        reason: REASON,
      }),
    ).resolves.toMatchObject({ ok: true });

    const form = new FormData();
    form.append("id", "inv_1");
    form.append("paymentId", "pay_desk");
    form.append("reason", REASON);
    await expect(markInvoicePaidOfflineAction(form)).resolves.toMatchObject({ ok: true });

    expect(state.invoice).toMatchObject({ status: "paid", paymentId: "pay_desk" });
    expect(taxGroup()).toEqual([
      { account: "commission", debit: "18.00", credit: "0.00" },
      { account: "tutor_payable", debit: "162.00", credit: "0.00" },
      { account: "tax", debit: "0.00", credit: "180.00" },
    ]);
    expect(balances()).toEqual({ cash: "-1180.00", commission: "150.00", tutor_payable: "850.00", tax: "180.00" });
  });
});

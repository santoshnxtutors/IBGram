import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * What a payment books, and what a payout and a refund take out of it, through
 * the real writers on a small in-memory ledger.
 *
 *   - The tutor's payable on a payment is what the payout run pays for it,
 *     whoever booked it: a card capture or the payments desk.
 *   - A refund gives back exactly what its payment booked. Refunded in full, in
 *     one go or in parts, nothing of the payment is left in commission, the
 *     tutor's payable or tax, whatever rule, city or flat fee priced it.
 *
 * The rules, unless a case says otherwise: 20% everywhere, and 10% + 50.00 in
 * Gurgaon, read first. The tutor teaches in Gurgaon. By hand:
 *
 *   on 1,000.00   Gurgaon 150.00 / 850.00     20% 200.00 / 800.00
 *   on 1,180.00   Gurgaon 168.00 / 1,012.00
 */

type Rec = Record<string, unknown>;

const { db, state, h } = vi.hoisted(() => {
  const state = {
    ledger: [] as Rec[],
    payments: [] as Rec[],
    refunds: [] as Rec[],
    invoices: [] as Rec[],
    packages: [] as Rec[],
    statements: [] as Rec[],
    cities: {} as Record<string, string>,
  };
  const same = (a: unknown, b: unknown) =>
    a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
  const size = (value: unknown) => (value instanceof Date ? value.getTime() : Number(String(value)));
  /** Equality, `in`, `not`, `gt`, `gte`, `lt` and `OR`: what these reads ask. */
  const matches = (row: Rec, where: Rec): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (key === "OR") return (want as Rec[]).some((branch) => matches(row, branch));
      if (want === null || typeof want !== "object" || want instanceof Date) return same(row[key] ?? null, want);
      return Object.entries(want as Rec).every(([op, operand]) => {
        const value = row[key];
        if (op === "in") return (operand as unknown[]).includes(value);
        if (op === "not") return !same(value ?? null, operand);
        if (op === "gt") return size(value) > size(operand);
        if (op === "gte") return size(value) >= size(operand);
        if (op === "lt") return size(value) < size(operand);
        // `packages: { none: {} }`: no payment here bought a package through the run.
        if (op === "none") return true;
        throw new Error(`No ${key}.${op} filter in this ledger`);
      });
    });
  const pick = (rows: Rec[], where: Rec = {}) => rows.filter((row) => matches(row, where));
  const update = (rows: Rec[], where: Rec, data: Rec) => {
    const hit = pick(rows, where);
    hit.forEach((row) => Object.assign(row, data));
    return { count: hit.length };
  };

  const db = {
    $executeRaw: vi.fn(async () => 1),
    // The row lock a package refund takes (`takeLessons`); one caller at a time here.
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
    commissionRule: { findMany: vi.fn() },
    tutorLocation: {
      findFirst: vi.fn(async ({ where }: { where: Rec }) => {
        const citySlug = state.cities[String(where.tutorId)];
        return citySlug ? { citySlug } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { tutorId: { in: string[] } } }) =>
        where.tutorId.in.flatMap((tutorId) => (state.cities[tutorId] ? [{ tutorId, citySlug: state.cities[tutorId] }] : [])),
      ),
    },
    user: { findFirst: vi.fn(async () => null) },
    tutor: {
      findUnique: vi.fn(async ({ where }: { where: Rec }) => ({ id: where.id, displayName: "Asha R" })),
      findMany: vi.fn(async () => []),
    },
    tuitionPackage: {
      findFirst: vi.fn(async ({ where }: { where: Rec }) => pick(state.packages, where)[0] ?? null),
      // No class booked against a package here.
      findMany: vi.fn(async ({ where }: { where: Rec }) =>
        pick(state.packages, where).map((pkg) => ({ ...pkg, teachingSessions: [] })),
      ),
      updateMany: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        const hit = pick(state.packages, where);
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      }),
      // A released claim gives lessons back.
      update: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        const row = pick(state.packages, where)[0];
        if (!row) throw new Error(`no package ${String(where.id)}`);
        return Object.assign(row, data);
      }),
    },
    auditLog: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
    invoice: {
      findFirst: vi.fn(async ({ where }: { where: Rec }) => pick(state.invoices, where)[0] ?? null),
      findUnique: vi.fn(async ({ where }: { where: Rec }) => pick(state.invoices, where)[0] ?? null),
      findMany: vi.fn(async ({ where }: { where: Rec }) =>
        pick(state.invoices, where).map((invoice) => ({
          ...invoice,
          payment: state.payments.find((payment) => payment.id === invoice.paymentId) ?? null,
        })),
      ),
    },
    payment: {
      findUnique: vi.fn(async ({ where }: { where: Rec }) => pick(state.payments, where)[0] ?? null),
      findMany: vi.fn(async ({ where }: { where: Rec }) => pick(state.payments, where)),
      create: vi.fn(async ({ data }: { data: Rec }) => {
        const row = { id: `pay_desk${state.payments.length + 1}`, createdAt: new Date(), gatewayPaymentId: null, ...data };
        state.payments.push(row);
        return { ...row };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => update(state.payments, where, data)),
    },
    refund: {
      findUnique: vi.fn(async ({ where }: { where: Rec }) => {
        const refund = pick(state.refunds, where)[0];
        if (!refund) return null;
        const payment = state.payments.find((row) => row.id === refund.paymentId)!;
        const refunds = state.refunds
          .filter((row) => row.paymentId === payment.id)
          .map(({ id, amount, status }) => ({ id, amount, status }));
        return { ...refund, payment: { ...payment, refunds } };
      }),
      findMany: vi.fn(async ({ where }: { where: Rec }) => pick(state.refunds, where)),
      updateMany: vi.fn(async ({ where, data }: { where: Rec; data: Rec }) => update(state.refunds, where, data)),
    },
    payout: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async ({ create }: { create: Rec }) => {
        state.statements.push(create);
        return { id: "payout_1" };
      }),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    ledgerEntry: {
      count: vi.fn(async ({ where }: { where: Rec }) => pick(state.ledger, where).length),
      createMany: vi.fn(async ({ data }: { data: Rec[] }) => {
        state.ledger.push(...data);
        return { count: data.length };
      }),
      findMany: vi.fn(async ({ where }: { where: Rec }) => pick(state.ledger, where)),
    },
  };
  return { db, state, h: { razorpay: vi.fn() } };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  AuditRequiredError: class extends Error {},
  RevealCapError: class extends Error {},
  recordReveal: vi.fn(),
  revealsRemaining: vi.fn(),
}));
vi.mock("../access", () => ({
  requireConfirmed: async () => ({ staffId: "staff_1", userId: "user_staff" }),
  requireCapability: async () => ({ staffId: "staff_1", userId: "user_staff" }),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("../work", () => ({ isPlaceholderStaffId: (id: string) => id.startsWith("env:") }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay, syncPayment: vi.fn(), ORDER_ID_RE: /^[\w-]{3,45}$/ }));
vi.mock("@/lib/integrations/runtime", () => ({ razorpayKeys: async () => ({ keyId: "rzp_test", keySecret: "secret" }) }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: vi.fn() }));

const { toMoney } = await import("@/lib/money/decimal");
const { ACCOUNTS, buildTransaction, recordSessionDelivered, toStoredEntries } = await import("@/lib/money/ledger");
const { postPaymentToLedger } = await import("@/lib/money/post-payment");
const { taxOut } = await import("@/lib/student/invoice-payment");
const { markPaidAction, recordManualPaymentAction, settleRefundAction } = await import("../payment-actions");
const { runPayoutsAction } = await import("../payout-actions");

const REASON = "NEFT N221104471 landed on 9 Dec, ticket 412";
const TAKEN = new Date("2026-11-20T05:00:00Z");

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
    const account = String(row.account);
    sums.set(account, (sums.get(account) ?? new Prisma.Decimal(0)).plus(String(row.credit)).minus(String(row.debit)));
  }
  return Object.fromEntries([...sums].map(([account, sum]) => [account, sum.toFixed(2)]));
}

/** Money the payments desk took, recorded against the tutor. Its payment id. */
async function desk(amount: string, reference = "NEFT N221104471"): Promise<string> {
  const result = await recordManualPaymentAction({
    amount,
    currency: "INR",
    method: "bank_transfer",
    reference,
    customerName: "Priya Menon",
    customerEmail: "priya@example.com",
    customerPhone: "+919876543210",
    tutorId: "tut_1",
    reason: REASON,
  });
  expect(result).toMatchObject({ ok: true });
  return String(state.payments.at(-1)!.id);
}

/** A paid payment with no ledger group: a card capture not booked yet, or one older than the ledger. */
function captured(id: string, amount: string): string {
  state.payments.push({
    id,
    orderId: `order_${id}`,
    status: "paid",
    amount: new Prisma.Decimal(amount),
    currency: "INR",
    tutorId: "tut_1",
    paidAt: TAKEN,
    createdAt: TAKEN,
    gatewayPaymentId: `rzp_${id}`,
    payerUserId: null,
    studentId: null,
    note: null,
  });
  return id;
}

/** A card capture, booked as the webhook books it. */
async function card(id: string, amount: string): Promise<string> {
  captured(id, amount);
  await expect(postPaymentToLedger(id)).resolves.toMatchObject({ posted: true });
  return id;
}

/** Settle a refund of `amount` on the payment, approved by somebody else. What it took from each account. */
async function refund(paymentId: string, amount: string): Promise<Record<string, string>> {
  const id = `ref_${state.refunds.length + 1}`;
  state.refunds.push({
    id,
    paymentId,
    amount: new Prisma.Decimal(amount),
    currency: "INR",
    status: "approved",
    reason: "Lessons cancelled by the family",
    gatewayRefundId: null,
    requestedById: "staff_2",
  });
  const result = await settleRefundAction({ refundId: id, reference: "NEFT RTN0001" });
  expect(result).toMatchObject({ ok: true });
  return Object.fromEntries(
    state.ledger
      .filter((row) => row.refType === "Refund" && row.refId === id && row.debit !== "0.00")
      .map((row) => [String(row.account), String(row.debit)]),
  );
}

/** A payout period around today, when the desk took the money. */
function aroundToday(): FormData {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const form = new FormData();
  form.append("periodStart", day(-1));
  form.append("periodEnd", day(2));
  return form;
}

/** A package row as `fulfilPackage` writes it: twelve 1,000.00 lessons, none taught. */
function pkg(id: string, paymentId: string, extra: Rec = {}): Rec {
  const row = { id, paymentId, status: "active", sessionsTotal: 12, sessionsUsed: 0, ratePerSession: new Prisma.Decimal("1000.00"), ...extra };
  state.packages.push(row);
  return row;
}

/**
 * A twelve-lesson checkout plan of 12,000.00 on `pkg_1`: booked as the tutor's
 * split, then moved into deferred revenue by the sale, as `fulfilPackage`
 * writes it (1,250.00 / 10,750.00 at the Gurgaon rule).
 */
async function plan(): Promise<string> {
  const id = await card("pay_plan", "12000.00");
  pkg("pkg_1", id);
  state.ledger.push(
    ...toStoredEntries(
      buildTransaction({
        txnId: `pkgsale_${id}`,
        refType: "TuitionPackage",
        refId: "pkg_1",
        currency: "INR",
        entryDate: TAKEN,
        lines: [
          { account: ACCOUNTS.commission, debit: toMoney("1250.00") },
          { account: ACCOUNTS.tutorPayable, debit: toMoney("10750.00") },
          { account: ACCOUNTS.deferredRevenue, credit: toMoney("12000.00") },
        ],
      }),
    ),
  );
  return id;
}

/** One of `pkg_1`'s lessons taught, as `recordSessionDelivered` books it: 1,000.00 at the package rate of 20%. */
function taught(lesson: number, packageId = "pkg_1"): void {
  (state.packages.find((row) => row.id === packageId) as { sessionsUsed: number }).sessionsUsed += 1;
  state.ledger.push(
    ...toStoredEntries(
      recordSessionDelivered({
        txnId: `pkg_${packageId}_s${lesson}`,
        packageId,
        rate: "1000.00",
        commission: "200.00",
        entryDate: TAKEN,
      }),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { ledger: [], payments: [], refunds: [], invoices: [], packages: [], statements: [] });
  state.cities = { tut_1: "gurgaon" };
  db.commissionRule.findMany.mockResolvedValue([
    rule("rule_all", "global", null, "20", null, 100),
    rule("rule_gurgaon", "city", "gurgaon", "10", "50.00", 50),
  ]);
  h.razorpay.mockResolvedValue({ id: "rfnd_TEST001", status: "processed" });
});

describe("the payments desk books what the payout run pays", () => {
  it("credits a recorded transfer to the tutor at the Gurgaon rule, as their statement pays it", async () => {
    await desk("1000.00");

    expect(balances()).toEqual({ cash: "-1000.00", commission: "150.00", tutor_payable: "850.00" });
    await expect(runPayoutsAction(aroundToday())).resolves.toMatchObject({ ok: true });
    expect(state.statements).toEqual([
      expect.objectContaining({ tutorId: "tut_1", grossAmount: "1000.00", commission: "150.00", netAmount: "850.00" }),
    ]);
  });

  it("credits an order marked paid at the Gurgaon rule too", async () => {
    state.payments.push({
      id: "pay_order",
      orderId: "order_pay_order",
      status: "created",
      amount: new Prisma.Decimal("1000.00"),
      currency: "INR",
      tutorId: "tut_1",
      paidAt: null,
      createdAt: new Date(),
      gatewayPaymentId: null,
      note: null,
    });

    await expect(markPaidAction({ paymentId: "pay_order", reason: REASON })).resolves.toMatchObject({ ok: true });

    expect(balances()).toEqual({ cash: "-1000.00", commission: "150.00", tutor_payable: "850.00" });
    await runPayoutsAction(aroundToday());
    expect(state.statements).toEqual([expect.objectContaining({ commission: "150.00", netAmount: "850.00" })]);
  });
});

describe("a refund gives back what its payment booked", () => {
  it("takes a flat-fee booking back in two halves to exactly what was booked", async () => {
    db.commissionRule.findMany.mockResolvedValue([rule("rule_all", "global", null, "10", "50.00", 100)]);
    // 10% + 50.00 of 1,000.00: 150.00 / 850.00. Each half takes half of each,
    // not the fee again on 500.00 (100.00 / 400.00).
    const id = await desk("1000.00");

    expect(await refund(id, "500.00")).toEqual({ commission: "75.00", tutor_payable: "425.00" });
    expect(await refund(id, "500.00")).toEqual({ commission: "75.00", tutor_payable: "425.00" });
    expect(balances()).toEqual({ cash: "0.00", commission: "0.00", tutor_payable: "0.00" });
  });

  it("takes a card capture booked at the Gurgaon rule back at that rule, not the house rate", async () => {
    const id = await card("pay_card", "1000.00");

    expect(await refund(id, "1000.00")).toEqual({ commission: "150.00", tutor_payable: "850.00" });
    expect(h.razorpay).toHaveBeenCalledTimes(1);
    expect(balances()).toEqual({ cash: "0.00", commission: "0.00", tutor_payable: "0.00" });
  });

  it("takes exactly an invoice's tax back out of tax across three refunds, the rest as booked", async () => {
    // The desk books 168.00 / 1,012.00 on 1,180.00; the invoice's 180.00 tax
    // then moves out of it, 18.00 from commission and 162.00 from the tutor.
    const id = await desk("1180.00");
    const payment = state.payments.find((row) => row.id === id) as {
      id: string;
      tutorId: string | null;
      paidAt: Date | null;
      createdAt: Date;
    };
    state.invoices.push({ id: "inv_1", number: "INV-2026-000123", status: "paid", paymentId: id, tax: new Prisma.Decimal("180.00") });
    const invoice = { number: "INV-2026-000123", amount: toMoney("1000.00"), tax: toMoney("180.00"), currency: "INR" };
    state.ledger.push(...toStoredEntries(await taxOut("inv_1", invoice, payment)));
    expect(balances()).toEqual({ cash: "-1180.00", commission: "150.00", tutor_payable: "850.00", tax: "180.00" });

    // Each account's share of the running total refunded, tax first, the tutor last:
    //   333.33  tax 180 x 333.33 / 1,180 = 50.85, commission 150 x 282.48 / 1,000 = 42.37, tutor the rest
    //   666.66  tax 101.69 in all, commission 84.75 in all
    //   1,180   everything booked
    expect(await refund(id, "333.33")).toEqual({ tax: "50.85", commission: "42.37", tutor_payable: "240.11" });
    expect(await refund(id, "333.33")).toEqual({ tax: "50.84", commission: "42.38", tutor_payable: "240.11" });
    expect(await refund(id, "513.34")).toEqual({ tax: "78.31", commission: "65.25", tutor_payable: "369.78" });
    expect(balances()).toEqual({ cash: "0.00", commission: "0.00", tutor_payable: "0.00", tax: "0.00" });
  });

  it("takes a payment with no booking back at the rule the payout run prices it with, city included", async () => {
    // Older than the ledger: no group of its own to read.
    const id = captured("pay_old", "1000.00");

    expect(await refund(id, "1000.00")).toEqual({ commission: "150.00", tutor_payable: "850.00" });
  });

  it("takes a checkout plan's refund back out of the lessons not yet taught", async () => {
    const id = await plan();

    expect(await refund(id, "4800.00")).toEqual({ deferred_revenue: "4800.00" });
    expect(balances()).toEqual({ cash: "-7200.00", commission: "0.00", tutor_payable: "0.00", deferred_revenue: "7200.00" });
    // 4.8 lessons, rounded up: 5 come off, and the 7,200.00 left pays for the other 7.
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 7, sessionsUsed: 0, status: "active" });
    // An untaught plan comes back in full, and the package closes.
    expect(await refund(id, "7200.00")).toEqual({ deferred_revenue: "7200.00" });
    expect(balances()).toEqual({ cash: "0.00", commission: "0.00", tutor_payable: "0.00", deferred_revenue: "0.00" });
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 0, sessionsUsed: 0, status: "cancelled" });
  });

  it("takes a plan booked straight into deferred revenue back out of it", async () => {
    pkg("pkg_1", "pay_plan");
    const id = await card("pay_plan", "12000.00");

    expect(await refund(id, "12000.00")).toEqual({ deferred_revenue: "12000.00" });
    expect(balances()).toEqual({ cash: "0.00", deferred_revenue: "0.00" });
  });

  it("refuses the part of a plan's refund that its taught lessons already earned", async () => {
    const id = await plan();
    // Three of its twelve 1,000.00 lessons taught: 9,000.00 still held for the rest.
    for (const lesson of [1, 2, 3]) taught(lesson);
    const owed = { cash: "-12000.00", commission: "600.00", tutor_payable: "2400.00", deferred_revenue: "9000.00" };
    expect(balances()).toEqual(owed);
    state.refunds.push({
      id: "ref_all",
      paymentId: id,
      amount: new Prisma.Decimal("12000.00"),
      currency: "INR",
      status: "approved",
      reason: "Lessons cancelled by the family",
      gatewayRefundId: null,
      requestedById: "staff_2",
    });

    const result = await settleRefundAction({ refundId: "ref_all", reference: "NEFT RTN0001" });

    const said =
      "Only ₹9,000.00 of order_pay_plan is still held for lessons not yet taught, and this refund would take ₹12,000.00 out of it, so nothing was sent and it is marked failed. A lesson already taught stays the tutor's: request a new refund of no more than ₹9,000.00.";
    expect(result).toEqual({ ok: false, error: said });
    expect(h.razorpay).not.toHaveBeenCalled();
    // Failed, so it no longer holds the payment's money against a smaller refund.
    expect(state.refunds[0]).toMatchObject({ status: "failed", failureReason: said });
    expect(balances()).toEqual(owed);

    expect(state.packages[0]).toMatchObject({ sessionsTotal: 12, sessionsUsed: 3, status: "active" });

    // What is untaught comes back, and nothing of the taught lessons moves.
    expect(await refund(id, "9000.00")).toEqual({ deferred_revenue: "9000.00" });
    expect(balances()).toEqual({ cash: "-3000.00", commission: "600.00", tutor_payable: "2400.00", deferred_revenue: "0.00" });
    // Its nine lessons go with it: nothing is left to book or teach.
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
  });

  it("books money Razorpay already sent past what is untaught, the taught part to refunds", async () => {
    // Sent before this release checked lessons: approved, Razorpay's id on it, never booked.
    const id = await plan();
    taught(1);
    state.refunds.push({
      id: "ref_sent",
      paymentId: id,
      amount: new Prisma.Decimal("12000.00"),
      currency: "INR",
      status: "approved",
      reason: "Lessons cancelled by the family",
      gatewayRefundId: "rfnd_SENT",
      requestedById: "staff_2",
    });

    const result = await settleRefundAction({ refundId: "ref_sent" });

    expect(result).toEqual({
      ok: true,
      message:
        "₹12,000.00 returned — ₹11,000.00 out of the package's lessons not yet taught. 11 lessons came off the package, which is now closed. ₹1,000.00 of it paid for lessons already taught, which stay the tutor's, so it is booked to refunds as money the business gave back. If the family was not meant to have it, recover it from them; nothing else needs doing here.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(state.refunds[0]).toMatchObject({ status: "settled", gatewayRefundId: "rfnd_SENT" });
    // The cash out is recorded, the package's deferred revenue stops at zero, and the taught lesson stays earned.
    expect(balances()).toEqual({ cash: "0.00", commission: "200.00", tutor_payable: "800.00", deferred_revenue: "0.00", refunds: "-1000.00" });
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 1, sessionsUsed: 1, status: "cancelled" });
  });

  it("refuses before any money moves when the booking does not add up to the payment", async () => {
    captured("pay_short", "1000.00");
    // A group that books 900.00 of the 1,000.00 taken.
    state.ledger.push(
      ...toStoredEntries(
        buildTransaction({
          txnId: "pay_pay_short",
          refType: "Payment",
          refId: "pay_short",
          currency: "INR",
          entryDate: TAKEN,
          lines: [
            { account: ACCOUNTS.cash, debit: toMoney("900.00") },
            { account: ACCOUNTS.commission, credit: toMoney("100.00") },
            { account: ACCOUNTS.tutorPayable, credit: toMoney("800.00") },
          ],
        }),
      ),
    );
    state.refunds.push({
      id: "ref_1",
      paymentId: "pay_short",
      amount: new Prisma.Decimal("1000.00"),
      currency: "INR",
      status: "approved",
      reason: "Lessons cancelled by the family",
      gatewayRefundId: null,
      requestedById: "staff_2",
    });

    const result = await settleRefundAction({ refundId: "ref_1" });

    expect(result).toEqual({
      ok: false,
      error:
        "The ledger's entries for order_pay_short do not add up to the ₹1,000.00 it took, so this refund cannot be taken back out of them exactly. Ask finance to correct the payment's entries, then settle it again.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(state.refunds[0]).toMatchObject({ status: "approved", failureReason: expect.stringContaining("do not add up") });
    expect(state.ledger.some((row) => row.refType === "Refund")).toBe(false);
  });
});

describe("a package refund takes the lessons it paid back", () => {
  /** An approved refund of `amount` on the plan, raised by staff unless `extra` says otherwise. Its id. */
  function approved(paymentId: string, amount: string, extra: Rec = {}): string {
    const id = `ref_${state.refunds.length + 1}`;
    state.refunds.push({
      id,
      paymentId,
      amount: new Prisma.Decimal(amount),
      currency: "INR",
      status: "approved",
      reason: "Lessons cancelled by the family",
      gatewayRefundId: null,
      requestedById: "staff_2",
      ...extra,
    });
    return id;
  }

  it("holds them before Razorpay is asked, so none can be taught while the money is on its way", async () => {
    const id = await plan();
    for (const lesson of [1, 2, 3]) taught(lesson);
    const refundId = approved(id, "4500.00");
    let during: Rec = {};
    h.razorpay.mockImplementation(async () => {
      during = { refund: state.refunds[0]!.status, ...state.packages[0] };
      return { id: "rfnd_TEST001", status: "processed" };
    });

    const result = await settleRefundAction({ refundId });

    // 4.5 lessons, rounded up: 5 of the 9 untaught come off before the call.
    expect(during).toMatchObject({ refund: "processing", sessionsTotal: 7, sessionsUsed: 3, status: "active" });
    expect(result).toEqual({
      ok: true,
      message: "₹4,500.00 returned — ₹4,500.00 out of the package's lessons not yet taught. 5 lessons came off the package; 4 still to teach.",
    });
    expect(state.refunds[0]).toMatchObject({ status: "settled", gatewayRefundId: "rfnd_TEST001" });
    // The 4,500.00 left pays for the 4 lessons still to teach, with 500.00 over.
    expect(balances()).toMatchObject({ deferred_revenue: "4500.00" });
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 7, sessionsUsed: 3, status: "active" });
  });

  it("gives the lessons back when Razorpay refuses, and marks it failed", async () => {
    const id = await plan();
    taught(1);
    const refundId = approved(id, "11000.00");
    h.razorpay.mockImplementation(async () => {
      expect(state.packages[0]).toMatchObject({ sessionsTotal: 1, status: "cancelled" });
      throw new Error("The amount exceeds the refundable balance");
    });

    const result = await settleRefundAction({ refundId });

    expect(result).toEqual({ ok: false, error: "Razorpay refused the refund: The amount exceeds the refundable balance" });
    expect(state.refunds[0]).toMatchObject({ status: "failed", failureReason: "The amount exceeds the refundable balance" });
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 12, sessionsUsed: 1, status: "active" });
    expect(state.ledger.some((row) => row.refType === "Refund")).toBe(false);
  });

  it("refuses, before Razorpay is asked, what another refund still on its way already holds", async () => {
    const id = await plan();
    for (const lesson of [1, 2, 3]) taught(lesson);
    // 6,000.00 already sending: 6 of the 9 untaught lessons held, its money not yet out of deferred revenue.
    approved(id, "6000.00", { status: "processing", gatewayRefundId: null, updatedAt: new Date() });
    Object.assign(state.packages[0]!, { sessionsTotal: 6 });
    const refundId = approved(id, "6000.00");

    const result = await settleRefundAction({ refundId });

    expect(result).toEqual({
      ok: false,
      error:
        "Only ₹3,000.00 of order_pay_plan is still held for lessons not yet taught, and this refund would take ₹6,000.00 out of it, so nothing was sent and it is marked failed. A lesson already taught stays the tutor's: request a new refund of no more than ₹3,000.00.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(state.refunds[1]).toMatchObject({ status: "failed" });
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 6, sessionsUsed: 3, status: "active" });
  });

  it("takes every untaught lesson for a student's own request, whatever its terms held back", async () => {
    const id = await plan();
    for (const lesson of [1, 2, 3]) taught(lesson);
    // Nine unused at 1,000.00, less a 10% administration charge.
    const refundId = approved(id, "8100.00", { source: "student", requestedById: null });

    await expect(settleRefundAction({ refundId })).resolves.toMatchObject({ ok: true });

    expect(state.packages[0]).toMatchObject({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
    // The charge stays in deferred revenue with no lesson against it, as an expired package's value does.
    expect(balances()).toMatchObject({ deferred_revenue: "900.00" });
  });

  it("takes them off the package a transfer moved them to", async () => {
    const id = await plan();
    for (const lesson of [1, 2, 3]) taught(lesson);
    Object.assign(state.packages[0]!, { status: "transferred", transferredToId: "pkg_2" });
    pkg("pkg_2", id, { sessionsTotal: 9 });
    taught(1, "pkg_2");

    expect(await refund(id, "4000.00")).toEqual({ deferred_revenue: "4000.00" });

    expect(state.packages[0]).toMatchObject({ sessionsTotal: 12, sessionsUsed: 3, status: "transferred" });
    expect(state.packages[1]).toMatchObject({ sessionsTotal: 5, sessionsUsed: 1, status: "active" });
    expect(balances()).toMatchObject({ deferred_revenue: "4000.00" });
  });

  it("counts a top-up's lessons and money with the package's own", async () => {
    const id = await plan();
    for (const lesson of [1, 2, 3]) taught(lesson);
    // Four more lessons sold onto the package: 16 in all, 13 untaught, 13,000.00 held.
    Object.assign(state.packages[0]!, { sessionsTotal: 16 });
    state.ledger.push(
      ...toStoredEntries(
        buildTransaction({
          txnId: "pkg_pkg_1_top16",
          refType: "TuitionPackage",
          refId: "pkg_1",
          currency: "INR",
          entryDate: TAKEN,
          lines: [
            { account: ACCOUNTS.cash, debit: toMoney("4000.00") },
            { account: ACCOUNTS.deferredRevenue, credit: toMoney("4000.00") },
          ],
        }),
      ),
    );

    expect(await refund(id, "12000.00")).toEqual({ deferred_revenue: "12000.00" });

    // The 1,000.00 left pays for one lesson whole, so one stays to teach.
    expect(state.packages[0]).toMatchObject({ sessionsTotal: 4, sessionsUsed: 3, status: "active" });
    expect(balances()).toMatchObject({ deferred_revenue: "1000.00" });
  });

  it("refuses when no package carries the payment, rather than guess which lessons go", async () => {
    const id = await plan();
    state.packages.length = 0;
    const refundId = approved(id, "1000.00");

    const result = await settleRefundAction({ refundId });

    expect(result).toEqual({
      ok: false,
      error:
        "This refund takes ₹1,000.00 out of what order_pay_plan holds for lessons, but no package carries that payment, so it is not clear which lessons it pays back. Nothing was sent. Ask an engineer to link the package to the payment, then settle it again.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    // Not failed: once the package is linked, the same refund settles.
    expect(state.refunds[0]).toMatchObject({ status: "approved" });
  });
});

import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Paying tutors.
 *
 * Every figure asserted here was computed by hand and the working is in the
 * comment above it. Recomputing the implementation inside the test would prove
 * only that the code agrees with itself, which is exactly the property that
 * holds right up until the arithmetic is wrong.
 *
 * The failures these guard against, in the order they would cost money:
 *
 *   1. **A second statement for the same period is a second payment.** The run
 *      must be idempotent against `@@unique([tutorId, periodStart, periodEnd])`
 *      and must not touch a statement already approved or paid.
 *   2. **An approval must re-check the figures.** A draft that no longer
 *      matches its payments — a refund landed, a rate changed — is a tutor
 *      being paid for something that was reversed.
 *   3. **Mark-paid must write the ledger with the status.** A payout recorded
 *      as paid without its entries leaves the tutor-payable liability standing
 *      for ever, and the books never balance again.
 *   4. **The period end is exclusive.** Two consecutive periods that both
 *      claim a session on the boundary pay for it twice.
 */

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  payout: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn(), findMany: vi.fn() },
  tutor: { findUnique: vi.fn(async () => ({ userId: "tutor-user-1" })), findMany: vi.fn(async (): Promise<unknown[]> => []) },
  // Orphaned captures are held out of payouts (invoice-payment.ts); none here.
  auditLog: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  // Nor the tax on a taxed invoice a payment paid; none here.
  invoice: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  // Nor a refund on any of them.
  refund: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  // Approve and mark-paid now refuse a tutor with nowhere to send the money
  // (payout-payee.ts). The tutor in these specs has an account on file.
  tutorBankAccount: {
    findUnique: vi.fn(async () => ({ accountName: "Asha Rao", accountMask: "••••1234", bankName: "HDFC Bank" })),
  },
}));
const notify = vi.hoisted(() => ({ notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })) }));
vi.mock("@/lib/notify/user", () => notify);

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireCapability: vi.fn(), requireConfirmed: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  },
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { AccessDeniedError } = await import("@/app/admin/_lib/access");
const { approvePayoutAction, markPayoutPaidAction, payoutStatement, runPayoutsAction } = await import(
  "../../_lib/payout-actions"
);

const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-11-01T00:00:00.000Z");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function payment(id: string, amount: string, day: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    tutorId: "tutor-1",
    amount: new Prisma.Decimal(amount),
    currency: "INR",
    paidAt: new Date(day),
    createdAt: new Date(day),
    ...extra,
  };
}

/** The house rule: 20% of everything, no flat fee, in force since 2020. */
function globalRule(overrides: Record<string, unknown> = {}) {
  return {
    id: "rule-global",
    scope: "global",
    refId: null,
    percentage: new Prisma.Decimal("20"),
    flatFee: null,
    appliesTo: "tuition",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    note: null,
    ...overrides,
  };
}

/** The two payments used by most cases: 1,500.00 and 2,000.00. */
const TWO_PAYMENTS = [
  payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z"),
  payment("pay-2", "2000.00", "2026-10-20T10:00:00.000Z"),
];

/** A stored statement that agrees with TWO_PAYMENTS under the global rule. */
function storedPayout(overrides: Record<string, unknown> = {}) {
  return {
    id: "payout-1",
    tutorId: "tutor-1",
    periodStart: START,
    periodEnd: END,
    status: "draft",
    currency: "INR",
    grossAmount: new Prisma.Decimal("3500.00"),
    commission: new Prisma.Decimal("700.00"),
    netAmount: new Prisma.Decimal("2800.00"),
    sessionCount: 2,
    reference: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "staff-1", username: "asha" });
  h.requireConfirmed.mockImplementation(async (capability: string, reason: string) => {
    // Mirrors the real gate, which is the thing under test on every money
    // action: under 8 characters is not a reason.
    if ((reason ?? "").trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
    return { staffId: "staff-1", username: "asha" };
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );

  db.payment.findMany.mockResolvedValue(TWO_PAYMENTS);
  // Delivered package sessions are a second earnings source for a payout:
  // recordSessionDelivered credits tutor_payable, so the tutor is owed for
  // them even though no Payment row exists in the period. Defaulted to empty
  // so the payment-only specs below read unchanged.
  db.tuitionPackage.findMany.mockResolvedValue([]);
  // Package earnings are now read from the LEDGER, not from TuitionPackage.
  // `recordSessionDelivered` writes one dated group per delivered session, so
  // the deferred-revenue debits are the authoritative record of what was
  // taught and when — `updatedAt` re-dated on any write and `sessionsUsed` is
  // cumulative, which overpaid a tutor every period after the first.
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tutorLocation.findMany.mockResolvedValue([]);
  db.commissionRule.findMany.mockResolvedValue([globalRule()]);
  db.payout.findMany.mockResolvedValue([]);
  db.payout.findUnique.mockResolvedValue(storedPayout());
  db.payout.upsert.mockResolvedValue({ id: "payout-1" });
  db.payout.updateMany.mockResolvedValue({ count: 1 });
  db.payout.deleteMany.mockResolvedValue({ count: 1 });
  db.ledgerEntry.createMany.mockResolvedValue({ count: 2 });
  db.auditLog.findMany.mockResolvedValue([]);
  db.invoice.findMany.mockResolvedValue([]);
  db.refund.findMany.mockResolvedValue([]);
});

const period = { periodStart: "2026-10-01", periodEnd: "2026-11-01" };

describe("runPayoutsAction", () => {
  it("pays a tutor for delivered package sessions, not only for payments", async () => {
    /**
     * The bug this covers: `recordSessionDelivered` credits `tutor_payable`
     * for every package session taught, but the payout run read `Payment`
     * rows only — so package teaching left a liability on the ledger that no
     * statement ever discharged. The tutor was simply never paid for it.
     *
     * Three sessions used at 800.00 each = 2,400.00 gross.
     * At the 20% default: commission 480.00, net 1,920.00.
     * Added to the 3,500.00 of payments already in this fixture:
     *   gross 5,900.00  commission 1,180.00  net 4,720.00
     */
    /**
     * Read from the LEDGER: one dated `deferred_revenue` debit per delivered
     * session, which `recordSessionDelivered` writes.
     *
     * The first version of this read `TuitionPackage.updatedAt` and looped
     * `sessionsUsed`. Both were wrong — `updatedAt` re-dates on ANY write
     * (extend, expire, transfer) and `sessionsUsed` is cumulative, so a
     * package with 4 sessions in November and 2 in December paid 4 and then
     * SIX: ten billed for six taught.
     */
    db.ledgerEntry.findMany.mockResolvedValue([
      { id: "le-1", refId: "pkg-1", debit: "800.00", entryDate: new Date("2026-10-18T10:00:00Z"), txnId: "pkg_pkg-1_s1" },
      { id: "le-2", refId: "pkg-1", debit: "800.00", entryDate: new Date("2026-10-19T10:00:00Z"), txnId: "pkg_pkg-1_s2" },
      { id: "le-3", refId: "pkg-1", debit: "800.00", entryDate: new Date("2026-10-20T10:00:00Z"), txnId: "pkg_pkg-1_s3" },
    ]);
    db.tuitionPackage.findMany.mockResolvedValue([
      { id: "pkg-1", tutorId: "tutor-1", subject: "Physics" },
    ]);

    const result = await runPayoutsAction(form(period));
    expect(result).toMatchObject({ ok: true });

    const written = db.payout.upsert.mock.calls[0]![0].create;
    expect(written.grossAmount).toBe("5900.00");
    expect(written.commission).toBe("1180.00");
    expect(written.netAmount).toBe("4720.00");
    // Two payments plus three package sessions.
    expect(written.sessionCount).toBe(5);
  });

  it("bills only the sessions delivered IN the period, not the package's running total", async () => {
    /**
     * The overpayment this source was rewritten to prevent. A 10-session
     * package with 4 taught in an earlier period and 2 in this one must bill
     * 2 — the earlier four were already paid. Reading `sessionsUsed` would
     * bill 6 and pay for the first four a second time.
     *
     * Two deliveries at 800.00 = 1,600.00 gross; at the 20% default that is
     * 320.00 commission and 1,280.00 net, on top of the fixture's 3,500.00 of
     * payments: gross 5,100.00, commission 1,020.00, net 4,080.00.
     */
    db.ledgerEntry.findMany.mockResolvedValue([
      { id: "le-5", refId: "pkg-1", debit: "800.00", entryDate: new Date("2026-10-10T10:00:00Z"), txnId: "pkg_pkg-1_s5" },
      { id: "le-6", refId: "pkg-1", debit: "800.00", entryDate: new Date("2026-10-11T10:00:00Z"), txnId: "pkg_pkg-1_s6" },
    ]);
    db.tuitionPackage.findMany.mockResolvedValue([
      { id: "pkg-1", tutorId: "tutor-1", subject: "Physics" },
    ]);

    const result = await runPayoutsAction(form(period));
    expect(result).toMatchObject({ ok: true });

    const written = db.payout.upsert.mock.calls[0]![0].create;
    expect(written.grossAmount).toBe("5100.00");
    expect(written.netAmount).toBe("4080.00");
    expect(written.sessionCount).toBe(4);

    // And the query is scoped to the period, not to the package's lifetime.
    const where = db.ledgerEntry.findMany.mock.calls[0]![0].where;
    expect(where.refType).toBe("TuitionPackage");
    expect(where.account).toBe("deferred_revenue");
    expect(where.entryDate).toBeDefined();
  });

  it("drafts a statement whose figures match a hand calculation", async () => {
    // 1,500.00 at 20% -> commission 300.00, net 1,200.00
    // 2,000.00 at 20% -> commission 400.00, net 1,600.00
    // totals: gross 3,500.00  commission 700.00  net 2,800.00
    const result = await runPayoutsAction(form(period));

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.upsert).toHaveBeenCalledTimes(1);
    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({
      tutorId: "tutor-1",
      grossAmount: "3500.00",
      commission: "700.00",
      netAmount: "2800.00",
      sessionCount: 2,
      currency: "INR",
      status: "draft",
    });
  });

  it("prices a line by the narrowest rule, flat fee included", async () => {
    // A city rule at a lower order number wins over the global one:
    //   1,500.00 at 15% = 225.00, plus a 50.00 flat fee -> commission 275.00
    //   net 1,500.00 - 275.00 = 1,225.00
    db.payment.findMany.mockResolvedValue([payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z")]);
    db.tutorLocation.findMany.mockResolvedValue([{ tutorId: "tutor-1", citySlug: "gurgaon" }]);
    db.commissionRule.findMany.mockResolvedValue([
      globalRule(),
      globalRule({
        id: "rule-city",
        scope: "city",
        refId: "gurgaon",
        percentage: new Prisma.Decimal("15"),
        flatFee: new Prisma.Decimal("50.00"),
        priority: 50,
      }),
    ]);

    await runPayoutsAction(form(period));

    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({
      grossAmount: "1500.00",
      commission: "275.00",
      netAmount: "1225.00",
      sessionCount: 1,
    });
  });

  it("drops an earning that lands exactly on the exclusive end of the period", async () => {
    // Midnight on 1 November belongs to November, not October. Both periods
    // claiming it is a session paid for twice.
    db.payment.findMany.mockResolvedValue([
      payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z"),
      payment("pay-boundary", "2000.00", "2026-11-01T00:00:00.000Z"),
    ]);

    await runPayoutsAction(form(period));

    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({
      grossAmount: "1500.00",
      commission: "300.00",
      netAmount: "1200.00",
      sessionCount: 1,
    });
  });

  it("creates on the unique period key, so running it twice is not a second payment", async () => {
    const result = await runPayoutsAction(form(period));

    expect(result).toMatchObject({ ok: true });
    const call = db.payout.upsert.mock.calls[0]![0];
    expect(call.where).toEqual({
      tutorId_periodStart_periodEnd: { tutorId: "tutor-1", periodStart: START, periodEnd: END },
    });
    expect(call.update.status).toBeUndefined();
  });

  it("refreshes an existing draft only while it is STILL a draft", async () => {
    // The guard is in the WHERE, not in the read above it. An approval landing
    // between the read and the write would otherwise have its figures rewritten
    // after somebody approved them — and mark-paid pays the stored net.
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);

    const result = await runPayoutsAction(form(period));

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect(db.payout.updateMany).toHaveBeenCalledWith({
      where: { tutorId: "tutor-1", periodStart: START, periodEnd: END, status: "draft" },
      // The figures and nothing else: status, approver and reference belong to
      // the decisions taken on the row.
      data: {
        grossAmount: "3500.00",
        commission: "700.00",
        netAmount: "2800.00",
        currency: "INR",
        sessionCount: 2,
      },
    });
  });

  it("leaves an approved statement completely alone", async () => {
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "approved" }]);

    const result = await runPayoutsAction(form(period));

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect((result as { message: string }).message).toMatch(/already approved or paid/);
  });

  it("skips a tutor paid in two currencies rather than adding them together", async () => {
    db.payment.findMany.mockResolvedValue([
      payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z"),
      payment("pay-2", "100.00", "2026-10-06T10:00:00.000Z", { currency: "USD" }),
    ]);

    const result = await runPayoutsAction(form(period));

    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect((result as { message: string }).message).toMatch(/INR and USD/);
  });

  it("refuses a period that does not end after it starts", async () => {
    const result = await runPayoutsAction(form({ periodStart: "2026-11-01", periodEnd: "2026-10-01" }));
    expect(result).toMatchObject({ ok: false });
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("says so plainly when there is nothing to pay", async () => {
    db.payment.findMany.mockResolvedValue([]);
    await expect(runPayoutsAction(form(period))).resolves.toMatchObject({ ok: true });
    expect(db.payout.upsert).not.toHaveBeenCalled();
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.payment.findMany.mockRejectedValue(new Error("connection terminated"));
    await expect(runPayoutsAction(form(period))).resolves.toMatchObject({
      ok: false,
      error: "connection terminated",
    });
  });

  it("explains a missing migration in words an operator can act on", async () => {
    db.payment.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const result = await runPayoutsAction(form(period));
    expect((result as { error: string }).error).toMatch(/Phase 5 migration/);
  });
});

describe("runPayoutsAction and a draft whose earnings have gone", () => {
  /** The run's removal: drafts only, so an approved or paid statement can never be removed. */
  const removal = (...tutorIds: string[]) => ({
    where: { tutorId: { in: tutorIds }, periodStart: START, periodEnd: END, status: "draft" },
  });

  it("removes it beside everyone else's new draft, instead of leaving a figure to approve", async () => {
    // tutor-2's October draft paid for a payment since refunded or held; the
    // period now holds nothing for tutor-2. tutor-1 has TWO_PAYMENTS.
    db.payout.findMany.mockResolvedValue([{ id: "payout-2", tutorId: "tutor-2", status: "draft" }]);

    const result = await runPayoutsAction(form(period));

    expect(db.payout.findMany).toHaveBeenCalledWith({
      where: { periodStart: START, periodEnd: END },
      select: { id: true, tutorId: true, status: true },
    });
    expect(db.payout.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-2"));
    // Not kept as a statement of nothing for somebody to approve.
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.payout.upsert).toHaveBeenCalledTimes(1);
    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({ tutorId: "tutor-1", grossAmount: "3500.00" });
    expect(result).toEqual({ ok: true, message: "1 drafted, 1 removed: no paid earnings left in the period." });
  });

  it("removes it when nobody has anything left in the period at all", async () => {
    db.payment.findMany.mockResolvedValue([]);
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);

    const result = await runPayoutsAction(form(period));

    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-1"));
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, message: "0 drafted, 1 removed: no paid earnings left in the period." });
  });

  it("does not claim a removal when the draft was approved a moment before", async () => {
    // Read as a draft, approved before the run's write: the WHERE matches nothing.
    db.payment.findMany.mockResolvedValue([]);
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);
    db.payout.deleteMany.mockResolvedValue({ count: 0 });

    expect(await runPayoutsAction(form(period))).toEqual({ ok: true, message: "0 drafted." });
  });

  it("never touches an approved or a paid statement", async () => {
    db.payment.findMany.mockResolvedValue([]);
    db.payout.findMany.mockResolvedValue([
      { id: "payout-3", tutorId: "tutor-3", status: "approved" },
      { id: "payout-4", tutorId: "tutor-4", status: "paid" },
    ]);

    const result = await runPayoutsAction(form(period));

    expect(result).toEqual({ ok: true, message: "No paid earnings in that period, so there is nothing to draft." });
    expect(db.payout.deleteMany).not.toHaveBeenCalled();
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.payout.upsert).not.toHaveBeenCalled();
  });

  it("drafts the period again once the held money is released", async () => {
    // tutor-1's October draft paid for pay-1, captured after its invoice closed
    // (orphaned) and so held: the period holds nothing for tutor-1.
    const pay = payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z");
    let usedOn: { paymentId: string; tax: Prisma.Decimal }[] = [];
    db.payment.findMany.mockResolvedValue([pay]);
    // The paid invoices `payoutAmounts` reads for it: none yet.
    db.invoice.findMany.mockImplementation(async () => usedOn);
    db.auditLog.findMany.mockResolvedValue([{ metadata: { paymentId: "pay-1", invoiceStatus: "void" } }]);
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);

    expect(await runPayoutsAction(form(period))).toEqual({
      ok: true,
      message: "0 drafted, 1 removed: no paid earnings left in the period.",
    });
    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-1"));
    expect(db.payout.upsert).not.toHaveBeenCalled();

    // Staff use it to mark another of the family's invoices paid. The draft is gone.
    usedOn = [{ paymentId: "pay-1", tax: new Prisma.Decimal("0.00") }];
    db.payout.findMany.mockResolvedValue([]);

    expect(await runPayoutsAction(form(period))).toEqual({ ok: true, message: "1 drafted." });
    // 1,500.00 at 20%: commission 300.00, net 1,200.00.
    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({
      tutorId: "tutor-1",
      grossAmount: "1500.00",
      commission: "300.00",
      netAmount: "1200.00",
      sessionCount: 1,
      status: "draft",
    });
  });

  it("makes the statement's advice true: the run removes a draft with nothing left", async () => {
    // Stored at 3,500.00; the period now holds nothing for tutor-1.
    db.payment.findMany.mockResolvedValue([]);
    const advice = "Run this period again to remove it: no paid earnings are left in the period.";

    const view = await payoutStatement("payout-1");
    expect(view.ok && view.problems.at(-1)).toBe(advice);
    const approval = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect((approval as { error: string }).error).toContain(advice);

    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);
    await runPayoutsAction(form(period));
    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-1"));
  });

  it("does not tell staff to run the period again for a draft the run will skip", async () => {
    // The draft holds TWO_PAYMENTS; a USD payment has since landed in the period.
    db.payment.findMany.mockResolvedValue([
      ...TWO_PAYMENTS,
      payment("pay-3", "100.00", "2026-10-25T10:00:00.000Z", { currency: "USD" }),
    ]);
    const advice =
      "Running this period again will not redraft it: earnings in INR and USD cannot share one statement. Settle this period with the tutor by hand.";

    const view = await payoutStatement("payout-1");
    expect(view.ok && view.problems.at(-1)).toBe(advice);

    const approval = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect(approval).toMatchObject({ ok: false });
    expect((approval as { error: string }).error).toContain(advice);
    expect((approval as { error: string }).error).not.toMatch(/run the period again to redraft/i);

    // And the run does skip it, as the advice says.
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);
    const run = await runPayoutsAction(form(period));
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect((run as { message: string }).message).toMatch(/tutor-1: earnings in INR and USD cannot share one statement/);
  });
});

describe("runPayoutsAction and a statement that pays nothing", () => {
  const removal = (...tutorIds: string[]) => ({
    where: { tutorId: { in: tutorIds }, periodStart: START, periodEnd: END, status: "draft" },
  });
  /** tutor-1's own rule: 0% plus a flat fee, read before the 20% house rule. */
  const flat = (fee: string) =>
    db.commissionRule.findMany.mockResolvedValue([
      globalRule(),
      globalRule({
        id: "rule-tutor",
        scope: "tutor",
        refId: "tutor-1",
        percentage: new Prisma.Decimal("0"),
        flatFee: new Prisma.Decimal(fee),
        priority: 50,
      }),
    ]);
  /** tutor-1 was paid 80.00. A 100.00 fee is capped at it: 80.00 / 80.00 / 0.00, one session. */
  const eighty = () => db.payment.findMany.mockResolvedValue([payment("pay-1", "80.00", "2026-10-05T10:00:00.000Z")]);
  const money = (value: string) => new Prisma.Decimal(value);

  it("removes a draft whose sessions all went to commission, rather than leave it to be refused", async () => {
    eighty();
    flat("100.00");
    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);

    const result = await runPayoutsAction(form(period));

    expect(db.payout.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-1"));
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, message: "0 drafted, 1 removed: nothing to pay after commission." });
  });

  it("drafts none for a tutor with no statement yet, and says why", async () => {
    // tutor-2 was paid 1,500.00 at 20%: 300.00 / 1,200.00.
    db.payment.findMany.mockResolvedValue([
      payment("pay-1", "80.00", "2026-10-05T10:00:00.000Z"),
      payment("pay-2", "1500.00", "2026-10-06T10:00:00.000Z", { tutorId: "tutor-2" }),
    ]);
    flat("100.00");

    expect(await runPayoutsAction(form(period))).toEqual({
      ok: true,
      message: "1 drafted, 1 not drafted: nothing to pay after commission.",
    });
    expect(db.payout.upsert).toHaveBeenCalledTimes(1);
    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({ tutorId: "tutor-2", netAmount: "1200.00" });
    expect(db.payout.deleteMany).not.toHaveBeenCalled();
  });

  it("writes nothing when that is all the period holds", async () => {
    eighty();
    flat("100.00");

    expect(await runPayoutsAction(form(period))).toEqual({
      ok: true,
      message: "Nothing new to draft — 1 with nothing to pay after commission",
    });
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("counts each kind of removal on its own", async () => {
    // tutor-1: all commission. tutor-2: a draft with nothing left in the
    // period. tutor-3: 1,500.00 at 20%, drafted.
    db.payment.findMany.mockResolvedValue([
      payment("pay-1", "80.00", "2026-10-05T10:00:00.000Z"),
      payment("pay-3", "1500.00", "2026-10-06T10:00:00.000Z", { tutorId: "tutor-3" }),
    ]);
    flat("100.00");
    db.payout.findMany.mockResolvedValue([
      { id: "payout-1", tutorId: "tutor-1", status: "draft" },
      { id: "payout-2", tutorId: "tutor-2", status: "draft" },
    ]);

    const result = await runPayoutsAction(form(period));

    expect(db.payout.deleteMany.mock.calls).toEqual([[removal("tutor-2")], [removal("tutor-1")]]);
    expect(result).toEqual({
      ok: true,
      message: "1 drafted, 1 removed: no paid earnings left in the period, 1 removed: nothing to pay after commission.",
    });
  });

  it("still drafts a statement that pays anything at all, held below the tutor's minimum as before", async () => {
    // 0% + 79.99 on 80.00 leaves the tutor 0.01, short of their 5,000.00 minimum.
    eighty();
    flat("79.99");
    db.tutor.findMany.mockResolvedValueOnce([{ id: "tutor-1", currency: "INR", payoutMinimum: money("5000.00") }]);
    db.payout.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ tutorId: "tutor-1", currency: "INR", netAmount: money("0.01") }]);

    expect(await runPayoutsAction(form(period))).toEqual({
      ok: true,
      message: "1 drafted, 1 held below the tutor's own payout minimum (carried forward until it is reached).",
    });
    expect(db.payout.upsert.mock.calls[0]![0].create).toMatchObject({
      grossAmount: "80.00",
      commission: "79.99",
      netAmount: "0.01",
      status: "draft",
    });
    expect(db.payout.deleteMany).not.toHaveBeenCalled();
  });

  it("makes the advice true when a rule now takes the whole of a draft", async () => {
    // Drafted at 20%: 80.00 / 16.00 / 64.00. tutor-1's 0% + 100.00 now takes all of it.
    eighty();
    flat("100.00");
    db.payout.findUnique.mockResolvedValue(
      storedPayout({ grossAmount: money("80.00"), commission: money("16.00"), netAmount: money("64.00"), sessionCount: 1 }),
    );
    const advice = "Run this period again to remove it: nothing is left to pay after commission.";

    const view = await payoutStatement("payout-1");
    expect(view.ok && view.problems.at(-1)).toBe(advice);
    const approval = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect((approval as { error: string }).error).toContain(advice);

    db.payout.findMany.mockResolvedValue([{ id: "payout-1", tutorId: "tutor-1", status: "draft" }]);
    await runPayoutsAction(form(period));
    expect(db.payout.deleteMany).toHaveBeenCalledWith(removal("tutor-1"));
  });

  it("shows a draft of nothing the way approval refuses it", async () => {
    // Stored as the rules still price it, so nothing has drifted.
    eighty();
    flat("100.00");
    db.payout.findUnique.mockResolvedValue(
      storedPayout({ grossAmount: money("80.00"), commission: money("80.00"), netAmount: money("0.00"), sessionCount: 1 }),
    );

    const view = await payoutStatement("payout-1");

    expect(view.ok && view.problems).toEqual([
      "There is nothing to pay on this statement.",
      "Run this period again to remove it: nothing is left to pay after commission.",
    ]);
  });
});

describe("approvePayoutAction", () => {
  it("refuses a reason that is not a sentence", async () => {
    const result = await approvePayoutAction(form({ id: "payout-1", reason: "ok" }));
    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("approves a draft that still adds up", async () => {
    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );

    expect(result).toMatchObject({ ok: true });
    // Compare-and-set, not a blind update: two reviewers must not both win.
    expect(db.payout.updateMany).toHaveBeenCalledWith({
      where: { id: "payout-1", status: "draft" },
      data: expect.objectContaining({ status: "approved", approvedById: "staff-1" }),
    });
  });

  it("REFUSES a statement whose stored figures no longer match its payments", async () => {
    // The payments add up to 2,800.00 net; the row claims 9,999.00. Approving
    // this is paying a tutor 7,199.00 they never earned.
    db.payout.findUnique.mockResolvedValue(storedPayout({ netAmount: new Prisma.Decimal("9999.00") }));

    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/does not add up/);
    expect((result as { error: string }).error).toMatch(/9,999.00/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a statement that has already been paid", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ status: "paid" }));
    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("is a no-op when it is already approved", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ status: "approved" }));
    await expect(
      approvePayoutAction(form({ id: "payout-1", reason: "October statement checked twice" })),
    ).resolves.toMatchObject({ ok: true, message: "Already approved." });
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("refuses the cutover sign-in, which has no staff row to attribute it to", async () => {
    h.requireConfirmed.mockResolvedValue({ staffId: "env:owner", username: "owner" });
    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no staff record/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("rolls back when somebody else moved the statement first", async () => {
    db.payout.updateMany.mockResolvedValue({ count: 0 });
    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/a moment ago/);
  });

  /** Figures that agree with the period, and pay nothing. */
  const worthNothing = (gross: string, commission: string, sessionCount: number) =>
    storedPayout({
      grossAmount: new Prisma.Decimal(gross),
      commission: new Prisma.Decimal(commission),
      netAmount: new Prisma.Decimal("0.00"),
      sessionCount,
    });

  it("refuses a statement of nothing in Mark paid's words, and says the run removes it", async () => {
    // Approved, Mark paid would refuse it for good, and the run would never
    // draft money released into the period after it.
    db.payment.findMany.mockResolvedValue([]);
    db.payout.findUnique.mockResolvedValue(worthNothing("0.00", "0.00", 0));

    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );

    expect(result).toEqual({
      ok: false,
      error:
        "There is nothing to pay on this statement. Run this period again to remove it: no paid earnings are left in the period.",
    });
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    db.payout.findUnique.mockResolvedValue({ ...worthNothing("0.00", "0.00", 0), status: "approved" });
    await expect(
      markPayoutPaidAction(form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234" })),
    ).resolves.toEqual({ ok: false, error: "There is nothing to pay on this statement." });
  });

  it("refuses one whose sessions all went to commission", async () => {
    // A 100% rule: 1,500.00 gross, 1,500.00 commission, 0.00 net, one session.
    db.payment.findMany.mockResolvedValue([payment("pay-1", "1500.00", "2026-10-05T10:00:00.000Z")]);
    db.commissionRule.findMany.mockResolvedValue([globalRule({ percentage: new Prisma.Decimal("100") })]);
    db.payout.findUnique.mockResolvedValue(worthNothing("1500.00", "1500.00", 1));

    const result = await approvePayoutAction(
      form({ id: "payout-1", reason: "October statement checked against payments" }),
    );

    expect(result).toEqual({
      ok: false,
      error:
        "There is nothing to pay on this statement. Run this period again to remove it: nothing is left to pay after commission.",
    });
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });
});

describe("markPayoutPaidAction", () => {
  const approved = () => db.payout.findUnique.mockResolvedValue(storedPayout({ status: "approved" }));

  it("will not record a payment with no bank reference", async () => {
    approved();
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/reconciled/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("writes the ledger entries in the same transaction as the status", async () => {
    approved();
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234", method: "bank" }),
    );

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.updateMany).toHaveBeenCalledWith({
      where: { id: "payout-1", status: "approved" },
      data: expect.objectContaining({ status: "paid", reference: "UTR99881234" }),
    });

    // 2,800.00 off the tutor-payable liability, 2,800.00 out of cash. Debits
    // equal credits, which is the only property that makes the ledger
    // checkable at all.
    const rows = db.ledgerEntry.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(2);
    expect(rows).toEqual([
      expect.objectContaining({ account: "tutor_payable", debit: "2800.00", credit: "0.00", refType: "Payout" }),
      expect.objectContaining({ account: "cash", debit: "0.00", credit: "2800.00", refType: "Payout" }),
    ]);
    expect(rows.every((row: { txnId: string }) => row.txnId === "payout:payout-1")).toBe(true);
  });

  it("tells the tutor in-app once paid, and a notify failure does not fail the payment", async () => {
    approved();
    // notifyUsers reports failure in its result and never throws; the payment stands.
    notify.notifyUsers.mockResolvedValueOnce({ created: 0, duplicates: 0, error: "notification table down" });
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234", method: "bank" }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(notify.notifyUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "payout.paid", subjectType: "Payout", subjectId: "payout-1" }),
      ["tutor-user-1"],
    );
  });

  it("refuses a statement nobody has approved", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ status: "draft" }));
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234" }),
    );
    expect(result).toMatchObject({ ok: false, error: "Approve the statement before marking it paid." });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses to pay the same statement twice", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ status: "paid", reference: "UTR1" }));
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Already paid under reference UTR1/);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a statement worth nothing, which would post an empty ledger entry", async () => {
    db.payout.findUnique.mockResolvedValue(
      storedPayout({ status: "approved", netAmount: new Prisma.Decimal("0.00") }),
    );
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: "Transfer sent this morning", reference: "UTR99881234" }),
    );
    expect(result).toMatchObject({ ok: false, error: "There is nothing to pay on this statement." });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a reason that is not a sentence, before anything is read", async () => {
    approved();
    const result = await markPayoutPaidAction(form({ id: "payout-1", reason: "sent", reference: "UTR99881234" }));
    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

describe("payoutStatement", () => {
  it("re-derives every line with the rule that priced it", async () => {
    const view = await payoutStatement("payout-1");

    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.lines).toHaveLength(2);
    expect(view.lines[0]).toMatchObject({ gross: "₹1,500.00", commission: "₹300.00", net: "₹1,200.00", rate: "20.00%" });
    expect(view.lines[1]).toMatchObject({ gross: "₹2,000.00", commission: "₹400.00", net: "₹1,600.00" });
    expect(view.net).toBe("₹2,800.00");
    expect(view.problems).toEqual([]);
  });

  it("names the disagreement when the stored row has drifted", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ netAmount: new Prisma.Decimal("9999.00") }));
    const view = await payoutStatement("payout-1");
    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.problems.join(" ")).toMatch(/no longer gross minus commission/);
    // A draft: the run redrafts it.
    expect(view.problems.at(-1)).toBe("Run this period again to redraft it before approving it.");
  });

  it("says plainly what staff do when an approved or paid statement has drifted", async () => {
    // Approved on 1,500.00 while the other 2,000.00 was held (an orphaned
    // capture, since released): nothing in the run or Mark paid will pay it.
    const held = { grossAmount: new Prisma.Decimal("1500.00"), commission: new Prisma.Decimal("300.00"), netAmount: new Prisma.Decimal("1200.00"), sessionCount: 1 };

    db.payout.findUnique.mockResolvedValue(storedPayout({ ...held, status: "approved" }));
    let view = await payoutStatement("payout-1");
    expect(view.ok && view.problems.at(-1)).toBe(
      "This statement is already approved, so running the period again will not change it, and Mark paid sends the approved figure. Nothing pays or recovers the difference automatically: settle it with the tutor by hand.",
    );

    db.payout.findUnique.mockResolvedValue(storedPayout({ ...held, status: "paid", reference: "UTR1" }));
    view = await payoutStatement("payout-1");
    expect(view.ok && view.problems.at(-1)).toBe(
      "This statement is already paid, so running the period again will not change it. Nothing pays or recovers the difference automatically: settle it with the tutor by hand.",
    );
  });

  it("degrades to a sentence when the statement has gone", async () => {
    db.payout.findUnique.mockResolvedValue(null);
    await expect(payoutStatement("gone")).resolves.toEqual({
      ok: false,
      error: "That statement no longer exists.",
    });
  });
});

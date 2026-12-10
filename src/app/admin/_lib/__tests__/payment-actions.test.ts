import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Money writes.
 *
 * Every assertion here is a figure computed by hand in a comment, not
 * recomputed from the implementation: a test that calls `commissionFor` to
 * decide what `commissionFor` should have produced passes whatever the code
 * does, including the wrong thing.
 *
 * The five failures that matter:
 *
 *   1. **A payment without its ledger entries.** Money that exists in one
 *      table and not the other. Both are written inside the same `run()`, so
 *      the entries are asserted on every recording path.
 *   2. **A requester approving their own refund.** The only control between
 *      one account and money leaving the business.
 *   3. **A refund larger than what is left.** Checked against every refund
 *      that still HOLDS, not only the settled ones — otherwise two requests
 *      for the full amount are each affordable on their own.
 *   4. **A fabricated settlement.** With Razorpay unconfigured the refund must
 *      stay `approved` with no gateway id and no ledger entries.
 *   5. **Float drift.** 0.1 + 0.2 is 0.30000000000000004, so a remaining
 *      balance computed with floats is wrong in the second decimal.
 */

const db = vi.hoisted(() => ({
  // The row lock a package refund takes on its packages (`takeLessons`).
  $queryRaw: vi.fn(),
  payment: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  refund: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  // The lessons a stalled send's claim took (`heldFor`).
  auditLog: { findFirst: vi.fn() },
  user: { findFirst: vi.fn() },
  tutor: { findUnique: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  // The tutor's city, for the city rung (`contextFor`). None here.
  tutorLocation: { findFirst: vi.fn() },
  ledgerEntry: { count: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
  // The taxed invoice a refunded payment paid, if any (refundSources).
  invoice: { findFirst: vi.fn() },
  // The package a refunded payment bought, if any (`untaught`).
  tuitionPackage: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireCapability: vi.fn(),
  requireConfirmed: vi.fn(),
  razorpay: vi.fn(),
  dispatchEvent: vi.fn(),
}));

class FakeAccessDenied extends Error {
  constructor(readonly capability: string, readonly reason: string) {
    super(`denied ${capability}`);
  }
}

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: h.requireCapability,
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: FakeAccessDenied,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("../work", () => ({ isPlaceholderStaffId: (id: string) => id.startsWith("env:") }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));

const {
  approveRefundAction,
  declineRefundAction,
  markPaidAction,
  recordManualPaymentAction,
  requestRefundAction,
  settleRefundAction,
} = await import("../payment-actions");
const { remainingRefundable, toMinorUnits } = await import("../payments");
const { toMoney } = await import("@/lib/money/decimal");

/** A Decimal column reads back as a Decimal; mirror that, never a float. */
const money = (value: string) => toMoney(value);

type EntryRow = { account: string; debit: string; credit: string; refType: string; refId: string; txnId: string };

/** The rows the last ledger write was handed. */
function lastEntries(): EntryRow[] {
  const call = db.ledgerEntry.createMany.mock.calls.at(-1);
  return (call?.[0]?.data ?? []) as EntryRow[];
}

function entry(rows: EntryRow[], account: string): EntryRow {
  const found = rows.find((row) => row.account === account);
  if (!found) throw new Error(`No ${account} entry in [${rows.map((r) => r.account).join(", ")}]`);
  return found;
}

/** Ledger rows a `where` of equalities and `OR` picks, as the ledger reads ask. */
function matching<Row extends Record<string, unknown>>(rows: readonly Row[], where: Record<string, unknown>): Row[] {
  const hit = (row: Row, clause: Record<string, unknown>): boolean =>
    Object.entries(clause).every(([key, want]) =>
      key === "OR" ? (want as Record<string, unknown>[]).some((branch) => hit(row, branch)) : row[key] === want,
    );
  return rows.filter((row) => hit(row, where));
}

const MANUAL = {
  amount: "12000",
  currency: "INR",
  method: "bank_transfer",
  reference: "NEFT N221104471",
  customerName: "Priya Menon",
  customerEmail: "Priya@Example.com",
  customerPhone: "+919876543210",
  note: "10 IB Physics HL sessions",
  reason: "Bank transfer landed on 9 Nov — ticket 412.",
};

/**
 * One refund row the actions can walk through: approve mutates it, the next
 * read sees the new status. A static mock would make the approve-then-settle
 * path untestable, which is the whole flow.
 */
let refundState: Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "secret";

  h.requireCapability.mockResolvedValue({ staffId: "approver", userId: "u-2", username: "ravi" });
  h.requireConfirmed.mockImplementation(async (capability: string, reason: string) => {
    if ((reason ?? "").trim().length < 8) throw new FakeAccessDenied(capability, "no-reason");
    return { staffId: "approver", userId: "u-2", username: "ravi" };
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  h.razorpay.mockResolvedValue({ id: "rfnd_TEST001", status: "processed" });

  // No commission rules on this environment, so the documented global default
  // of 20% applies. Every figure below is computed from that.
  db.commissionRule.findMany.mockResolvedValue([]);
  db.tutorLocation.findFirst.mockResolvedValue(null);
  db.user.findFirst.mockResolvedValue(null);
  db.tutor.findUnique.mockResolvedValue({ id: "tutor-1", displayName: "Asha R" });
  db.ledgerEntry.count.mockResolvedValue(0);
  db.ledgerEntry.createMany.mockResolvedValue({ count: 3 });
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.invoice.findFirst.mockResolvedValue(null);
  db.tuitionPackage.findMany.mockResolvedValue([]);
  db.tuitionPackage.updateMany.mockResolvedValue({ count: 1 });
  db.$queryRaw.mockResolvedValue([]);
  db.auditLog.findFirst.mockResolvedValue(null);
  db.refund.findMany.mockImplementation(async () => (refundState.payment as { refunds: unknown[] }).refunds);
  db.payment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "pay-new",
    ...data,
  }));
  db.payment.updateMany.mockResolvedValue({ count: 1 });
  db.payment.findUnique.mockResolvedValue({
    id: "pay-1",
    orderId: "order_ABC123",
    status: "paid",
    amount: money("12000.00"),
    currency: "INR",
    tutorId: "tutor-1",
    paidAt: new Date("2026-05-01T10:00:00Z"),
    createdAt: new Date("2026-05-01T09:00:00Z"),
    refunds: [],
  });

  refundState = {
    id: "ref-1",
    status: "requested",
    amount: money("4500.00"),
    currency: "INR",
    reason: "Parent cancelled the remaining sessions.",
    requestedById: "requester",
    gatewayRefundId: null,
    payment: {
      id: "pay-1",
      orderId: "order_ABC123",
      amount: money("12000.00"),
      currency: "INR",
      gatewayPaymentId: "pay_RZPTEST",
      tutorId: "tutor-1",
      paidAt: new Date("2026-05-01T10:00:00Z"),
      createdAt: new Date("2026-05-01T09:00:00Z"),
      // This refund's own row, as the payment carries it. The settle-time
      // ceiling has to exclude it or every refund blocks itself.
      refunds: [{ id: "ref-1", amount: money("4500.00"), status: "requested" }],
    },
  };
  db.refund.findUnique.mockImplementation(async () => ({ ...refundState }));
  db.refund.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "ref-new",
    ...data,
  }));
  db.refund.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(refundState, data);
    return { count: 1 };
  });
});

/* -------------------------------------------------------------------------- */

describe("remainingRefundable", () => {
  it("subtracts every refund that still holds", () => {
    // 12,000.00 - 4,500.00 = 7,500.00
    const left = remainingRefundable(money("12000.00"), [{ amount: money("4500.00"), status: "settled" }]);
    expect(left.toFixed(2)).toBe("7500.00");
  });

  it("counts a refund that is only requested, not yet settled", () => {
    // Two requests for 6,000.00 each against a 12,000.00 payment: after the
    // first, 6,000.00 is left. Counting only settled refunds would say
    // 12,000.00 and let both be approved.
    const left = remainingRefundable(money("12000.00"), [{ amount: money("6000.00"), status: "requested" }]);
    expect(left.toFixed(2)).toBe("6000.00");
  });

  it("releases the amount of a declined or failed refund", () => {
    const left = remainingRefundable(money("1000.00"), [
      { amount: money("400.00"), status: "declined" },
      { amount: money("600.00"), status: "failed" },
    ]);
    expect(left.toFixed(2)).toBe("1000.00");
  });

  it("does not drift: 1000.30 less 0.10 and 0.20 is exactly 1000.00", () => {
    // In IEEE-754, 0.1 + 0.2 is 0.30000000000000004 and this comes out as
    // 999.9999999999999. Decimal gives the figure a human would write.
    const left = remainingRefundable(money("1000.30"), [
      { amount: money("0.10"), status: "requested" },
      { amount: money("0.20"), status: "approved" },
    ]);
    expect(left.toFixed(2)).toBe("1000.00");
  });

  it("clamps a historic over-refund to zero rather than offering a negative ceiling", () => {
    const left = remainingRefundable(money("500.00"), [{ amount: money("800.00"), status: "settled" }]);
    expect(left.toFixed(2)).toBe("0.00");
  });
});

describe("toMinorUnits", () => {
  it("sends 4,500.00 rupees as 450000 paise", () => {
    expect(toMinorUnits(money("4500.00"), "INR")).toBe(450000);
  });

  it("keeps the paisa: 0.07 is 7, not 7.000000000000001", () => {
    expect(toMinorUnits(money("0.07"), "INR")).toBe(7);
  });

  it("refuses an amount it cannot send honestly", () => {
    expect(() => toMinorUnits(money("0"), "INR")).toThrow(/cannot be sent to the gateway/);
  });
});

/* -------------------------------------------------------------------------- */

describe("recordManualPaymentAction", () => {
  it("writes the payment and its ledger entries in one go", async () => {
    const result = await recordManualPaymentAction(MANUAL);
    expect(result).toMatchObject({ ok: true });

    // The amount reaches Prisma as an exact string, never a float.
    expect(db.payment.create.mock.calls[0]![0].data).toMatchObject({
      orderId: "manual-neft-n221104471",
      status: "paid",
      amount: "12000.00",
      currency: "INR",
      customerEmail: "priya@example.com",
      paymentMethod: "bank_transfer",
      bankReference: "NEFT N221104471",
    });

    // 12,000.00 at the 20% global default: commission 2,400.00, tutor 9,600.00.
    // Debits 12,000.00; credits 2,400.00 + 9,600.00 = 12,000.00.
    const rows = lastEntries();
    expect(rows).toHaveLength(3);
    expect(entry(rows, "cash")).toMatchObject({ debit: "12000.00", credit: "0.00" });
    expect(entry(rows, "commission")).toMatchObject({ debit: "0.00", credit: "2400.00" });
    expect(entry(rows, "tutor_payable")).toMatchObject({ debit: "0.00", credit: "9600.00" });
    expect(rows.every((row) => row.refType === "Payment" && row.refId === "pay-new")).toBe(true);
    expect(new Set(rows.map((row) => row.txnId))).toEqual(new Set(["payment:pay-new"]));
  });

  it("reports the commission and the tutor's share in the message", async () => {
    const result = await recordManualPaymentAction(MANUAL);
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/2,400\.00/);
    expect((result as { message: string }).message).toMatch(/9,600\.00/);
  });

  it("links the payer when an account has that email, and says nothing when none does", async () => {
    db.user.findFirst.mockResolvedValue({ id: "user-7" });
    await recordManualPaymentAction(MANUAL);
    expect(db.payment.create.mock.calls[0]![0].data.studentId).toBe("user-7");

    vi.clearAllMocks();
    db.ledgerEntry.count.mockResolvedValue(0);
    db.commissionRule.findMany.mockResolvedValue([]);
    db.user.findFirst.mockResolvedValue(null);
    db.payment.create.mockResolvedValue({ id: "pay-new", orderId: "manual-x" });
    await recordManualPaymentAction({ ...MANUAL, reference: "NEFT X" });
    expect(db.payment.create.mock.calls[0]![0].data.studentId).toBeNull();
  });

  it("refuses exponent notation, so a typo cannot book a billion rupees", async () => {
    const result = await recordManualPaymentAction({ ...MANUAL, amount: "1e9" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/plain figure in rupees/);
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("refuses a negative and a zero amount", async () => {
    for (const amount of ["-500", "0", "0.00"]) {
      expect(await recordManualPaymentAction({ ...MANUAL, amount })).toMatchObject({ ok: false });
    }
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("refuses a method that is not an off-platform one", async () => {
    const result = await recordManualPaymentAction({ ...MANUAL, method: "razorpay" });
    expect(result).toMatchObject({ ok: false });
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("explains a duplicate reference instead of booking the money twice", async () => {
    db.payment.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    const result = await recordManualPaymentAction(MANUAL);
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/already been recorded/);
  });

  it("needs a reason of at least eight characters", async () => {
    const result = await recordManualPaymentAction({ ...MANUAL, reason: "ok" });
    expect(result).toMatchObject({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.payment.create.mockRejectedValue(new Error("connection terminated"));
    await expect(recordManualPaymentAction(MANUAL)).resolves.toMatchObject({ ok: false });
  });
});

/* -------------------------------------------------------------------------- */

describe("markPaidAction", () => {
  beforeEach(() => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "pending",
      amount: money("12000.00"),
      currency: "INR",
      tutorId: "tutor-1",
      paidAt: null,
    });
  });

  it("flips the status and writes the entries together", async () => {
    const result = await markPaidAction({ paymentId: "pay-1", reference: "NEFT 9981", reason: "Bank statement checked." });
    expect(result).toMatchObject({ ok: true });

    expect(db.payment.updateMany.mock.calls[0]![0]).toMatchObject({
      // Guarded: a webhook landing in the same second must not be overwritten.
      where: { id: "pay-1", status: { not: "paid" } },
    });

    // Same 20% split as above on 12,000.00.
    const rows = lastEntries();
    expect(entry(rows, "cash").debit).toBe("12000.00");
    expect(entry(rows, "commission").credit).toBe("2400.00");
    expect(entry(rows, "tutor_payable").credit).toBe("9600.00");
  });

  it("does not write a second ledger group when one already exists", async () => {
    // The failure this prevents: two groups for one payment means the ledger
    // claims the money arrived twice.
    db.ledgerEntry.count.mockResolvedValue(3);
    await expect(markPaidAction({ paymentId: "pay-1", reason: "Bank statement checked." })).resolves.toMatchObject({
      ok: true,
    });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("changes nothing when it is already paid", async () => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "paid",
      amount: money("12000.00"),
      currency: "INR",
      tutorId: null,
      paidAt: new Date("2026-05-01T10:00:00Z"),
    });
    await expect(markPaidAction({ paymentId: "pay-1", reason: "Bank statement checked." })).resolves.toMatchObject({
      ok: true,
      message: "Already paid — nothing was changed.",
    });
    expect(db.payment.updateMany).not.toHaveBeenCalled();
  });

  it("rolls back when somebody else marked it paid first", async () => {
    db.payment.updateMany.mockResolvedValue({ count: 0 });
    const result = await markPaidAction({ paymentId: "pay-1", reason: "Bank statement checked." });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/marked paid by somebody else/);
  });

  it("needs a reason", async () => {
    await expect(markPaidAction({ paymentId: "pay-1", reason: "" })).resolves.toMatchObject({ ok: false });
    expect(db.payment.updateMany).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("requestRefundAction", () => {
  const ASK = { paymentId: "pay-1", amount: "4500", reason: "Parent cancelled the remaining sessions." };

  it("creates the request with the amount as an exact string", async () => {
    const result = await requestRefundAction(ASK);
    expect(result).toMatchObject({ ok: true });
    expect(db.refund.create.mock.calls[0]![0].data).toMatchObject({
      paymentId: "pay-1",
      amount: "4500.00",
      currency: "INR",
      status: "requested",
      requestedById: "approver",
      reason: ASK.reason,
    });
  });

  it("refuses more than is left, naming both figures", async () => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "paid",
      amount: money("12000.00"),
      currency: "INR",
      refunds: [{ amount: money("4500.00"), status: "settled" }],
    });
    // 12,000.00 - 4,500.00 = 7,500.00 left, so 7,500.01 must be refused.
    const result = await requestRefundAction({ ...ASK, amount: "7500.01" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/7,500\.00/);
    expect((result as { error: string }).error).toMatch(/12,000\.00/);
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("allows exactly what is left", async () => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "paid",
      amount: money("12000.00"),
      currency: "INR",
      refunds: [{ amount: money("4500.00"), status: "settled" }],
    });
    await expect(requestRefundAction({ ...ASK, amount: "7500.00" })).resolves.toMatchObject({ ok: true });
    expect(db.refund.create.mock.calls[0]![0].data.amount).toBe("7500.00");
  });

  it("counts a refund still waiting for approval against the ceiling", async () => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "paid",
      amount: money("12000.00"),
      currency: "INR",
      refunds: [{ amount: money("12000.00"), status: "requested" }],
    });
    const result = await requestRefundAction({ ...ASK, amount: "1" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Nothing is left to refund/);
  });

  it("refuses a payment that was never paid", async () => {
    db.payment.findUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order_ABC123",
      status: "failed",
      amount: money("12000.00"),
      currency: "INR",
      refunds: [],
    });
    const result = await requestRefundAction(ASK);
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Only a paid payment/);
  });

  it("refuses a sign-in with no staff record, because requestedById is a real key", async () => {
    h.requireConfirmed.mockResolvedValue({ staffId: "env:owner", userId: "env:owner", username: "owner" });
    const result = await requestRefundAction(ASK);
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no staff record/);
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("needs a reason", async () => {
    await expect(requestRefundAction({ ...ASK, reason: "short" })).resolves.toMatchObject({ ok: false });
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  describe("on a package", () => {
    /** A 12,000.00 plan of twelve 1,000.00 lessons, `taught` of them taught, as its deferred revenue reads. */
    function plan(taught: number, refunds: { id: string; amount: ReturnType<typeof money>; status: string }[] = []) {
      db.payment.findUnique.mockResolvedValue({
        id: "pay-1",
        orderId: "order_ABC123",
        status: "paid",
        amount: money("12000.00"),
        currency: "INR",
        refunds,
      });
      db.tuitionPackage.findMany.mockResolvedValue([{ id: "pkg-1", teachingSessions: [{ id: "ses-1" }] }]);
      db.ledgerEntry.findMany.mockResolvedValue([
        { credit: money("12000.00"), debit: money("0.00") },
        ...Array.from({ length: taught }, () => ({ credit: money("0.00"), debit: money("1000.00") })),
      ]);
    }

    it("lets an untaught plan be refunded in full", async () => {
      plan(0);
      await expect(requestRefundAction({ ...ASK, amount: "12000.00" })).resolves.toMatchObject({ ok: true });
      expect(db.refund.create.mock.calls[0]![0].data.amount).toBe("12000.00");
    });

    it("refuses what the taught lessons already earned, and says how much can come back", async () => {
      plan(3);
      const result = await requestRefundAction({ ...ASK, amount: "12000.00" });
      expect(result).toEqual({
        ok: false,
        error:
          "Only ₹9,000.00 of order_ABC123 is still held for lessons not yet taught, so ₹12,000.00 cannot come back: a lesson already taught stays the tutor's. Request no more than ₹9,000.00.",
      });
      expect(db.refund.create).not.toHaveBeenCalled();
      // What its packages' lessons, late cancellations and settled refunds moved.
      expect(db.ledgerEntry.findMany.mock.calls[0]![0].where).toEqual({
        account: "deferred_revenue",
        OR: [
          { refType: "Payment", refId: "pay-1" },
          { refType: "TuitionPackage", refId: { in: ["pkg-1"] } },
          { refType: "TeachingSession", refId: { in: ["ses-1"] } },
          { refType: "Refund", refId: { in: [] } },
        ],
      });

      await expect(requestRefundAction({ ...ASK, amount: "9000.00" })).resolves.toMatchObject({ ok: true });
    });

    it("counts a refund still on its way against the lessons not yet taught", async () => {
      plan(3, [
        { id: "ref-0", amount: money("2000.00"), status: "settled" },
        { id: "ref-9", amount: money("4000.00"), status: "approved" },
        { id: "ref-8", amount: money("1000.00"), status: "declined" },
      ]);
      // The settled refund's debit is in what the ledger read gives back.
      db.ledgerEntry.findMany.mockResolvedValue([
        { credit: money("12000.00"), debit: money("0.00") },
        ...Array.from({ length: 3 }, () => ({ credit: money("0.00"), debit: money("1000.00") })),
        { credit: money("0.00"), debit: money("2000.00") },
      ]);

      const result = await requestRefundAction({ ...ASK, amount: "3000.01" });

      expect((result as { error: string }).error).toBe(
        "Only ₹3,000.00 of order_ABC123 is still held for lessons not yet taught, after the ₹4,000.00 already being refunded, so ₹3,000.01 cannot come back: a lesson already taught stays the tutor's. Request no more than ₹3,000.00.",
      );
      expect(db.ledgerEntry.findMany.mock.calls[0]![0].where.OR[3]).toEqual({ refType: "Refund", refId: { in: ["ref-0"] } });
      await expect(requestRefundAction({ ...ASK, amount: "3000.00" })).resolves.toMatchObject({ ok: true });
    });
  });
});

/* -------------------------------------------------------------------------- */

describe("approveRefundAction", () => {
  const OK_REASON = "Sessions never delivered — agreed with the parent.";

  it("refuses the person who asked for it", async () => {
    // THE control. One account that can both request and approve is one
    // compromised login away from moving money out of the business.
    h.requireConfirmed.mockResolvedValue({ staffId: "requester", userId: "u-1", username: "asha" });
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/somebody else has to approve it/);
    expect(db.refund.updateMany).not.toHaveBeenCalled();
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("approves somebody else's, calls the gateway and settles", async () => {
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });
    expect(result).toMatchObject({ ok: true });

    expect(h.razorpay).toHaveBeenCalledWith("/payments/pay_RZPTEST/refund", expect.objectContaining({
      // 4,500.00 rupees is 450000 paise. An integer, not a float.
      amount: 450000,
      speed: "normal",
    }));

    // Claimed before the call, so no second settle can send it too.
    const claim = db.refund.updateMany.mock.calls[1]![0];
    expect(claim.where).toEqual({ id: "ref-1", status: { in: ["approved", "failed"] } });
    expect(claim.data).toMatchObject({ status: "processing" });
    expect(db.refund.updateMany.mock.invocationCallOrder[1]).toBeLessThan(h.razorpay.mock.invocationCallOrder[0]!);
    const settle = db.refund.updateMany.mock.calls.at(-1)![0];
    expect(settle.where).toMatchObject({ id: "ref-1", status: { in: ["approved", "failed", "processing"] } });
    expect(settle.data).toMatchObject({ status: "settled", gatewayRefundId: "rfnd_TEST001", failureReason: null });

    // 4,500.00 refunded at the 20% default: 900.00 off commission, 3,600.00
    // clawed back from the tutor. Debits 900.00 + 3,600.00 = 4,500.00 credit.
    const rows = lastEntries();
    expect(rows).toHaveLength(3);
    expect(entry(rows, "tutor_payable")).toMatchObject({ debit: "3600.00", credit: "0.00" });
    expect(entry(rows, "commission")).toMatchObject({ debit: "900.00", credit: "0.00" });
    expect(entry(rows, "cash")).toMatchObject({ debit: "0.00", credit: "4500.00" });
    expect(rows.every((row) => row.refType === "Refund" && row.txnId === "refund:ref-1")).toBe(true);
  });

  it("takes a taxed invoice's share back out of tax, so refunds in parts give back exactly the tax booked", async () => {
    // 1,180.00 paid an invoice of 1,000.00 + 180.00 tax, and Mark paid
    // (offline) booked the 180.00 into tax. 333.33 and 333.33 already went back
    // (50.85 and 50.84 of tax); this last 513.34 takes the 78.31 that is left.
    // Each on its own share would be 50.85 + 50.85 + 78.31 = 180.01. The
    // payment itself has no group (booked before the ledger), so the rest is
    // priced again.
    db.invoice.findFirst.mockResolvedValue({ id: "inv-1" });
    db.ledgerEntry.findMany.mockResolvedValue([
      { refType: "Invoice", account: "tax", debit: money("0.00"), credit: money("180.00") },
    ]);
    refundState.amount = money("513.34");
    refundState.payment = {
      ...(refundState.payment as Record<string, unknown>),
      amount: money("1180.00"),
      refunds: [
        { id: "ref-a", amount: money("333.33"), status: "settled" },
        { id: "ref-b", amount: money("333.33"), status: "settled" },
        { id: "ref-1", amount: money("513.34"), status: "requested" },
      ],
    };

    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    expect(result).toMatchObject({ ok: true });
    expect(db.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { paymentId: "pay-1", status: "paid", tax: { gt: 0 } } }),
    );
    // The other 435.03 at the 20% default: 87.01 commission, 348.02 tutor.
    const rows = lastEntries();
    expect(rows).toHaveLength(4);
    expect(entry(rows, "tax")).toMatchObject({ debit: "78.31", credit: "0.00" });
    expect(entry(rows, "tutor_payable")).toMatchObject({ debit: "348.02", credit: "0.00" });
    expect(entry(rows, "commission")).toMatchObject({ debit: "87.01", credit: "0.00" });
    expect(entry(rows, "cash")).toMatchObject({ debit: "0.00", credit: "513.34" });
    expect(rows.every((row) => row.refType === "Refund" && row.txnId === "refund:ref-1")).toBe(true);
    expect((result as { message: string }).message).toMatch(/78\.31 out of the tax held for the authority/);
  });

  it("gives back exactly the tax a settled card payment booked, read from that group", async () => {
    // The capture's own group (1,180.00 at the 20% default: 236.00 / 944.00),
    // then the group settleInvoicePayment (and Mark paid (offline)) books when
    // it turns an invoice of 1,000.00 + 180.00 tax paid: Cr tax 180.00.
    const { taxOut } = await import("@/lib/student/invoice-payment");
    const { recordPayment, toStoredEntries } = await import("@/lib/money/ledger");
    const paidAt = new Date("2026-05-01T10:00:00Z");
    const booked = toStoredEntries(
      recordPayment({ txnId: "pay_pay-1", paymentId: "pay-1", gross: "1180.00", commission: "236.00", entryDate: paidAt }),
    );
    db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      matching(booked, where),
    );
    booked.push(
      ...toStoredEntries(
        await taxOut(
          "inv-1",
          { number: "INV-1", amount: money("1000.00"), tax: money("180.00"), currency: "INR" },
          { id: "pay-1", tutorId: "tutor-1", paidAt, createdAt: new Date("2026-05-01T09:00:00Z") },
        ),
      ),
    );
    db.invoice.findFirst.mockResolvedValue({ id: "inv-1" });
    refundState.amount = money("1180.00");
    refundState.payment = {
      ...(refundState.payment as Record<string, unknown>),
      amount: money("1180.00"),
      refunds: [{ id: "ref-1", amount: money("1180.00"), status: "requested" }],
    };

    await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    // All of it back: 180.00 out of tax, and the 1,000.00 at the 20% default.
    const rows = lastEntries();
    expect(entry(rows, "tax")).toMatchObject({ debit: "180.00", credit: "0.00" });
    expect(entry(rows, "commission")).toMatchObject({ debit: "200.00", credit: "0.00" });
    expect(entry(rows, "tutor_payable")).toMatchObject({ debit: "800.00", credit: "0.00" });
    expect(entry(rows, "cash")).toMatchObject({ debit: "0.00", credit: "1180.00" });
  });

  it("splits as before when the invoice's tax was never booked into tax", async () => {
    db.invoice.findFirst.mockResolvedValue({ id: "inv-1" });
    db.ledgerEntry.findMany.mockResolvedValue([]);

    await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    const rows = lastEntries();
    expect(rows.map((row) => row.account).sort()).toEqual(["cash", "commission", "tutor_payable"]);
  });

  it("names both halves of the clawback in the message", async () => {
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });
    expect((result as { message: string }).message).toMatch(/3,600\.00/);
    expect((result as { message: string }).message).toMatch(/900\.00/);
  });

  it("leaves the refund approved, with no gateway id, when Razorpay is not configured", async () => {
    delete process.env.RAZORPAY_KEY_ID;
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/RAZORPAY_KEY_ID/);
    expect(h.razorpay).not.toHaveBeenCalled();
    // Approved, and nothing more. A fabricated gateway id and a settledAt
    // would put a refund in the ledger that Razorpay never heard of.
    expect(refundState.status).toBe("approved");
    expect(refundState.gatewayRefundId).toBeNull();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("records why the gateway refused, so a retry is informed", async () => {
    h.razorpay.mockRejectedValue(new Error("The amount exceeds the refundable balance"));
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/exceeds the refundable balance/);
    expect(refundState.status).toBe("failed");
    expect(refundState.failureReason).toMatch(/exceeds the refundable balance/);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("will not approve a refund that is already decided", async () => {
    refundState.status = "settled";
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/already settled/);
  });

  it("needs a reason", async () => {
    await expect(approveRefundAction({ refundId: "ref-1", reason: "nope" })).resolves.toMatchObject({ ok: false });
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("declineRefundAction", () => {
  it("records the decline reason and frees the amount", async () => {
    const result = await declineRefundAction({ refundId: "ref-1", reason: "Sessions were delivered — see the notes." });
    expect(result).toMatchObject({ ok: true });
    expect(db.refund.updateMany.mock.calls[0]![0].data).toMatchObject({
      status: "declined",
      declineReason: "Sessions were delivered — see the notes.",
      approvedById: null,
    });
  });

  it("needs a reason of its own", async () => {
    await expect(declineRefundAction({ refundId: "ref-1", reason: "no" })).resolves.toMatchObject({ ok: false });
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("settleRefundAction", () => {
  beforeEach(() => {
    refundState.status = "approved";
  });

  it("retries the gateway call without asking for a second reason", async () => {
    const result = await settleRefundAction({ refundId: "ref-1" });
    expect(result).toMatchObject({ ok: true });
    expect(h.requireConfirmed).not.toHaveBeenCalled();
    expect(h.razorpay).toHaveBeenCalledOnce();
    expect(refundState.status).toBe("settled");
  });

  it("refuses to settle an off-platform refund without a bank reference", async () => {
    (refundState.payment as { gatewayPaymentId: string | null }).gatewayPaymentId = null;
    const result = await settleRefundAction({ refundId: "ref-1" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/sent by hand/);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("settles an off-platform refund once the transfer reference is given", async () => {
    (refundState.payment as { gatewayPaymentId: string | null }).gatewayPaymentId = null;
    const result = await settleRefundAction({ refundId: "ref-1", reference: "NEFT R55120" });
    expect(result).toMatchObject({ ok: true });
    expect(h.razorpay).not.toHaveBeenCalled();
    // No gateway issued this, so no gateway id is invented for it.
    expect(refundState.gatewayRefundId).toBeNull();
    const rows = lastEntries();
    expect(entry(rows, "cash").credit).toBe("4500.00");
    expect(rows.every((row) => row.note === "Returned off-platform — NEFT R55120")).toBe(true);
  });

  it("is idempotent once settled", async () => {
    refundState.status = "settled";
    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({
      ok: true,
      message: "Already settled.",
    });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("does not write a second ledger group for the same refund", async () => {
    db.ledgerEntry.count.mockResolvedValue(3);
    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses to settle more than the payment has left, even from failed", async () => {
    /**
     * The sequence this closes: a gateway failure sets `failed`, which stops
     * holding against the payment, so a second refund can be requested and
     * settled while this one is still retryable from the row.
     *
     * 12,000.00 payment, 9,000.00 settled elsewhere, so 3,000.00 is left and
     * the 4,500.00 asked for here must not be sent.
     */
    refundState.status = "failed";
    (refundState.payment as { refunds: unknown[] }).refunds = [
      { id: "ref-1", amount: money("4500.00"), status: "failed" },
      { id: "ref-2", amount: money("9000.00"), status: "settled" },
    ];
    const result = await settleRefundAction({ refundId: "ref-1" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/3,000\.00/);
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("writes the gateway id down before the bookkeeping", async () => {
    // So that a settle transaction which fails after the call cannot leave a
    // row whose retry asks Razorpay for the same refund a second time.
    await settleRefundAction({ refundId: "ref-1" });
    const remembered = db.refund.updateMany.mock.calls.find(
      (call) => (call[0] as { where: { gatewayRefundId?: unknown } }).where.gatewayRefundId === null,
    );
    expect(remembered).toBeDefined();
    expect((remembered![0] as { data: { gatewayRefundId: string } }).data.gatewayRefundId).toBe("rfnd_TEST001");
  });

  it("raises payment.refunded for the payment's own accounts after the commit", async () => {
    Object.assign(refundState.payment as object, { studentId: "stu-1", payerUserId: "parent-1" });
    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });

    expect(h.dispatchEvent).toHaveBeenCalledOnce();
    expect(h.dispatchEvent.mock.calls[0][0]).toMatchObject({
      type: "payment.refunded",
      subjectType: "Payment",
      subjectId: "pay-1",
      payload: { userIds: ["stu-1", "parent-1"], amount: "4500.00", currency: "INR" },
    });
    // After the settle committed, never before it.
    expect(h.mutateAs.mock.invocationCallOrder[0]).toBeLessThan(h.dispatchEvent.mock.invocationCallOrder[0]);
  });

  it("raises nothing when the payment names no account", async () => {
    // With no ids, a `student` rule would resolve to every student.
    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });
    expect(h.dispatchEvent).not.toHaveBeenCalled();
  });

  it("does not ask the gateway again when it already issued this refund", async () => {
    refundState.gatewayRefundId = "rfnd_TEST001";
    const result = await settleRefundAction({ refundId: "ref-1" });
    expect(result).toMatchObject({ ok: true });
    expect(h.razorpay).not.toHaveBeenCalled();
    // The bookkeeping still happens — that is what was outstanding.
    expect(entry(lastEntries(), "cash").credit).toBe("4500.00");
  });
});

/* -------------------------------------------------------------------------- */

describe("a package refund refused at settlement", () => {
  const OK_REASON = "Sessions never delivered — agreed with the parent.";

  /** A 12,000.00 plan of twelve 1,000.00 lessons with three taught, refunded in full. */
  beforeEach(() => {
    refundState.amount = money("12000.00");
    refundState.payment = {
      ...(refundState.payment as Record<string, unknown>),
      refunds: [{ id: "ref-1", amount: money("12000.00"), status: "requested" }],
    };
    db.tuitionPackage.findMany.mockResolvedValue([
      { id: "pkg-1", status: "active", sessionsTotal: 12, sessionsUsed: 3, ratePerSession: money("1000.00"), teachingSessions: [] },
    ]);
    db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      where.account === "deferred_revenue"
        ? [
            { credit: money("12000.00"), debit: money("0.00") },
            ...Array.from({ length: 3 }, () => ({ credit: money("0.00"), debit: money("1000.00") })),
          ]
        : // The capture, booked straight into deferred revenue because it bought a package.
          [
            { refType: "Payment", account: "cash", debit: money("12000.00"), credit: money("0.00") },
            { refType: "Payment", account: "deferred_revenue", debit: money("0.00"), credit: money("12000.00") },
          ],
    );
  });

  it("does not tell staff to retry a refund it marked failed", async () => {
    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    expect(result).toEqual({
      ok: true,
      message:
        "Approved, but not settled: Only ₹9,000.00 of order_ABC123 is still held for lessons not yet taught, and this refund would take ₹12,000.00 out of it, so nothing was sent and it is marked failed. A lesson already taught stays the tutor's: request a new refund of no more than ₹9,000.00.",
    });
    expect(refundState.status).toBe("failed");
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("still says to retry when the gateway failed, since a failed send can be retried", async () => {
    refundState.amount = money("9000.00");
    h.razorpay.mockRejectedValue(new Error("Gateway timeout"));
    const pkg = { id: "pkg-1", status: "active", sessionsTotal: 12, sessionsUsed: 3, ratePerSession: money("1000.00"), teachingSessions: [] };
    db.tuitionPackage.findMany.mockImplementation(async () => [{ ...pkg }]);
    db.tuitionPackage.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(pkg, data);
      return { count: 1 };
    });
    db.tuitionPackage.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => Object.assign(pkg, data));

    const result = await approveRefundAction({ refundId: "ref-1", reason: OK_REASON });

    expect(result).toEqual({
      ok: true,
      message:
        "Approved, but not settled yet: Razorpay refused the refund: Gateway timeout Retry the settlement from the row once that is sorted.",
    });
    // Its nine lessons came off before the call and went back after it.
    expect(db.tuitionPackage.updateMany.mock.calls.map((call) => call[0])).toEqual([
      {
        where: { id: "pkg-1", sessionsTotal: 12, sessionsUsed: 3, status: "active" },
        data: { sessionsTotal: 3, status: "cancelled" },
      },
    ]);
    expect(db.tuitionPackage.update).toHaveBeenCalledWith({ where: { id: "pkg-1" }, data: { sessionsTotal: 12, status: "active" } });
    expect(pkg).toMatchObject({ sessionsTotal: 12, sessionsUsed: 3, status: "active" });
    expect(refundState.status).toBe("failed");
  });
});

describe("a refund caught part way through its send", () => {
  beforeEach(() => {
    refundState.status = "processing";
  });

  it("is left alone while the send may still be running", async () => {
    refundState.updatedAt = new Date(Date.now() - 60_000);

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({
      ok: false,
      error: "This refund is being sent to Razorpay right now. Reload in a few minutes to see how it went.",
    });
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });

  it("is booked once Razorpay's id is on it, without asking again or taking lessons twice", async () => {
    refundState.updatedAt = new Date(Date.now() - 60_000);
    refundState.gatewayRefundId = "rfnd_SENT";

    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });

    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(refundState.status).toBe("settled");
    expect(entry(lastEntries(), "cash").credit).toBe("4500.00");
  });

  it("is sent again once it has stalled, with the lessons its claim took, and gives them back if refused", async () => {
    const stalled = new Date(Date.now() - 20 * 60_000);
    refundState.updatedAt = stalled;
    db.auditLog.findFirst.mockResolvedValue({
      afterJson: { status: "processing", held: { packageId: "pkg-1", lessons: 5, keep: 4, before: "active" } },
    });
    // Razorpay has no refund for it (the stalled send never got there), then refuses the new one.
    h.razorpay.mockResolvedValueOnce({ items: [{ id: "rfnd_OTHER", notes: { refundId: "ref-9" } }] });
    h.razorpay.mockRejectedValueOnce(new Error("Gateway timeout"));
    // Once given back, 9,000.00 is held again on a package at 7 of 12 with 3 taught.
    db.tuitionPackage.findMany.mockResolvedValue([
      { id: "pkg-1", status: "active", sessionsTotal: 7, sessionsUsed: 3, ratePerSession: money("1000.00"), teachingSessions: [] },
    ]);
    db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: { account?: string } }) =>
      where.account === "deferred_revenue" ? [{ credit: money("9000.00"), debit: money("0") }] : [],
    );

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({ ok: false, error: "Razorpay refused the refund: Gateway timeout" });
    // Taken over only from the stalled claim it read, and no new lessons taken.
    const [claim, release] = db.refund.updateMany.mock.calls.map((call) => call[0]);
    expect(claim.where).toEqual({ id: "ref-1", status: "processing", updatedAt: stalled });
    expect(db.auditLog.findFirst.mock.calls[0]![0].where).toEqual({ action: "refund.send", entityType: "Refund", entityId: "ref-1" });
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
    // Given back only by the attempt holding the claim, under the package lock taken first.
    expect(release.where).toEqual({ id: "ref-1", status: "processing", updatedAt: claim.data.updatedAt, gatewayRefundId: null });
    expect(release.data).toEqual({ status: "failed", failureReason: "Gateway timeout" });
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.refund.updateMany.mock.invocationCallOrder[1]!);
    expect(db.tuitionPackage.update).toHaveBeenCalledWith({ where: { id: "pkg-1" }, data: { sessionsTotal: 12 } });
  });

  it("records a stalled send Razorpay already has, without sending it again", async () => {
    refundState.updatedAt = new Date(Date.now() - 20 * 60_000);
    h.razorpay.mockResolvedValueOnce({ items: [{ id: "rfnd_LOST", notes: { refundId: "ref-1" } }] });

    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });

    // One call, the read of the payment's refunds; no send.
    expect(h.razorpay.mock.calls).toEqual([["/payments/pay_RZPTEST/refunds?count=100"]]);
    expect(refundState).toMatchObject({ status: "settled", gatewayRefundId: "rfnd_LOST" });
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(entry(lastEntries(), "cash").credit).toBe("4500.00");
  });

  it("sends a stalled refund again when Razorpay's only record of it failed", async () => {
    refundState.updatedAt = new Date(Date.now() - 20 * 60_000);
    h.razorpay.mockResolvedValueOnce({ items: [{ id: "rfnd_FAILED", status: "failed", notes: { refundId: "ref-1" } }] });

    await expect(settleRefundAction({ refundId: "ref-1" })).resolves.toMatchObject({ ok: true });

    expect(h.razorpay).toHaveBeenCalledTimes(2);
    expect(h.razorpay.mock.calls[1]![0]).toBe("/payments/pay_RZPTEST/refund");
    expect(refundState).toMatchObject({ status: "settled", gatewayRefundId: "rfnd_TEST001" });
  });

  it("sends nothing when it cannot ask Razorpay whether a stalled send got there", async () => {
    refundState.updatedAt = new Date(Date.now() - 20 * 60_000);
    h.razorpay.mockRejectedValueOnce(new Error("Gateway timeout"));

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({
      ok: false,
      error: "Could not check with Razorpay whether this refund was already sent (Gateway timeout), so nothing was sent. Try again in a few minutes.",
    });
    expect(h.razorpay).toHaveBeenCalledOnce();
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });

  it("answers that it is being sent before any check that would write to it", async () => {
    refundState.updatedAt = new Date(Date.now() - 60_000);
    // Over-committed: another 9,000.00 on the same 12,000.00 payment, so the ceiling check would refuse and note it.
    (refundState.payment as { refunds: unknown[] }).refunds = [
      { id: "ref-1", amount: money("4500.00"), status: "processing" },
      { id: "ref-2", amount: money("9000.00"), status: "approved" },
    ];

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({
      ok: false,
      error: "This refund is being sent to Razorpay right now. Reload in a few minutes to see how it went.",
    });
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });

  it("says Razorpay sent it, and that a retry records it, when recording the sent refund fails", async () => {
    refundState.status = "approved";
    db.ledgerEntry.createMany.mockRejectedValueOnce(new Error("Connection reset"));

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({
      ok: false,
      error: "Razorpay sent this refund (rfnd_TEST001), but recording it failed, so the ledger does not show it yet. Press Retry settlement to record it; Razorpay is not asked to send it again.",
    });
    // Written on the row too, so the next person to open it knows (the mock keeps rolled-back writes, so not its status).
    expect(db.refund.updateMany.mock.calls.at(-1)![0]).toMatchObject({
      where: { id: "ref-1", status: { in: ["approved", "failed", "processing"] } },
      data: { failureReason: expect.stringContaining("Razorpay sent this refund (rfnd_TEST001)") },
    });
  });

  it("says to wait out the send window when the refund id could not be written down either", async () => {
    refundState.status = "approved";
    db.ledgerEntry.createMany.mockRejectedValueOnce(new Error("Connection reset"));
    const run = h.mutateAs.getMockImplementation()!;
    h.mutateAs.mockImplementation(async (ctx: unknown, input: { action: string; run: (tx: unknown) => Promise<unknown> }) => {
      if (input.action === "refund.gateway_sent") throw new Error("Connection reset");
      return run(ctx, input);
    });

    const result = await settleRefundAction({ refundId: "ref-1" });

    expect(result).toEqual({
      ok: false,
      error: "Razorpay sent this refund (rfnd_TEST001), but recording it failed, so the ledger does not show it yet. Press Retry settlement in 15 minutes to record it; Razorpay is not asked to send it again.",
    });
    expect(db.refund.updateMany.mock.calls.at(-1)![0]).toMatchObject({
      where: { id: "ref-1", status: { in: ["approved", "failed", "processing"] } },
      data: { failureReason: expect.stringContaining("Razorpay sent this refund (rfnd_TEST001)") },
    });
  });
});

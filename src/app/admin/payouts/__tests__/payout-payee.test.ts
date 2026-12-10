import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { encryptAccountNumber } from "@/app/(dashboard)/tutor/_lib/bank-details";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Where a payout goes, and whether it may go yet.
 *
 *   - No approval or payment to a destination that is not on file (bank
 *     account for bank, UPI id for UPI); "manual" is staff's declared exception.
 *   - The tutor's "hold until it reaches X" holds: a statement stays a draft
 *     until their unpaid statements together reach the minimum.
 *   - The account number is revealed only with payouts.manage and a reason,
 *     and the reveal is logged BEFORE anything is decrypted.
 *   - Re-deriving one statement reads only that tutor's package deliveries.
 */

const KEY_HEX = "11".repeat(32);
const KEY = Buffer.from(KEY_HEX, "hex");

const BANK = { accountName: "Asha Rao", accountMask: "••••1234", bankName: "HDFC Bank" };

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  payout: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn(), findMany: vi.fn() },
  tutor: { findUnique: vi.fn(), findMany: vi.fn() },
  tutorBankAccount: { findUnique: vi.fn() },
  // Orphaned captures are held out of payouts (invoice-payment.ts); none here.
  auditLog: { findMany: vi.fn(async () => []) },
  // Nor the tax on a taxed invoice a payment paid; none here.
  invoice: { findMany: vi.fn(async () => []) },
  // Nor a refund on any of them.
  refund: { findMany: vi.fn(async () => []) },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })) }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: vi.fn(async () => undefined) }));

/** What happened, in order: the reveal must be logged before anything is decrypted. */
const order = vi.hoisted(() => [] as string[]);
vi.mock("@/app/(dashboard)/tutor/_lib/bank-details", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/(dashboard)/tutor/_lib/bank-details")>();
  return {
    ...actual,
    decryptAccountNumber: (blob: string, key: Buffer) => {
      order.push("decrypt");
      return actual.decryptAccountNumber(blob, key);
    },
  };
});

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireCapability: vi.fn(),
  requireConfirmed: vi.fn(),
  recordReveal: vi.fn(),
  revealsRemaining: vi.fn(),
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  recordReveal: h.recordReveal,
  revealsRemaining: h.revealsRemaining,
  AuditRequiredError: class extends Error {},
  RevealCapError: class RevealCapError extends Error {},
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
const { approvePayoutAction, markPayoutPaidAction, payoutStatement, revealPayeeAction, runPayoutsAction } =
  await import("../../_lib/payout-actions");

const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-11-01T00:00:00.000Z");
const REASON = "Paying the October statement";

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function payment(id: string, amount: string, currency = "INR") {
  const day = new Date("2026-10-05T10:00:00.000Z");
  return { id, tutorId: "tutor-1", amount: new Prisma.Decimal(amount), currency, paidAt: day, createdAt: day };
}

/** 3,500.00 of payments at 20% = 2,800.00 net, matching the stored row. */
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

/** The tutor's own row: currency, payout preferences, and the account for notify. */
function tutorRow(overrides: Record<string, unknown> = {}) {
  return {
    userId: "tutor-user-1",
    currency: "INR",
    payoutMethod: "bank",
    payoutUpiId: null,
    payoutMinimum: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.BANK_DETAILS_KEY = KEY_HEX;
  h.requireCapability.mockResolvedValue({ staffId: "staff-1", username: "asha" });
  h.requireConfirmed.mockImplementation(async (capability: string, reason: string) => {
    if ((reason ?? "").trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
    return { staffId: "staff-1", username: "asha" };
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  order.length = 0;
  h.recordReveal.mockImplementation(async () => {
    order.push("log");
  });
  h.revealsRemaining.mockResolvedValue(49);

  db.payment.findMany.mockResolvedValue([payment("pay-1", "1500.00"), payment("pay-2", "2000.00")]);
  db.tuitionPackage.findMany.mockResolvedValue([]);
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tutorLocation.findMany.mockResolvedValue([]);
  db.commissionRule.findMany.mockResolvedValue([
    {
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
    },
  ]);
  db.payout.findMany.mockResolvedValue([]);
  db.payout.findUnique.mockResolvedValue(storedPayout());
  db.payout.upsert.mockResolvedValue({ id: "payout-1" });
  db.payout.updateMany.mockResolvedValue({ count: 1 });
  db.ledgerEntry.createMany.mockResolvedValue({ count: 2 });
  db.tutor.findUnique.mockResolvedValue(tutorRow());
  db.tutor.findMany.mockResolvedValue([]);
  db.tutorBankAccount.findUnique.mockResolvedValue(BANK);
});

describe("approving needs somewhere to send the money", () => {
  it("refuses a rupee statement when the tutor has no bank account on file", async () => {
    db.tutorBankAccount.findUnique.mockResolvedValue(null);

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no bank account on file/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a tutor who chose UPI but gave no UPI id", async () => {
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutMethod: "upi" }));

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect((result as { error: string }).error).toMatch(/no UPI id on file/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("says the table is missing, by code, rather than blaming the tutor", async () => {
    db.tutorBankAccount.findUnique.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect((result as { error: string }).error).toMatch(/002-tutor-bank-account\.sql/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
  });

  it("blames the missing account, not the preferences migration, when only that column is missing", async () => {
    db.tutor.findUnique
      .mockRejectedValueOnce(Object.assign(new Error("column"), { code: "P2022" }))
      .mockResolvedValue(tutorRow());
    db.tutorBankAccount.findUnique.mockResolvedValue(null);

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect((result as { error: string }).error).toMatch(/no bank account on file/);
    expect((result as { error: string }).error).not.toMatch(/003-tutor-payout-preferences/);
  });

  it("does not ask an overseas statement for an Indian bank account", async () => {
    db.payment.findMany.mockResolvedValue([payment("pay-1", "1500.00", "USD"), payment("pay-2", "2000.00", "USD")]);
    db.payout.findUnique.mockResolvedValue(storedPayout({ currency: "USD" }));
    db.tutorBankAccount.findUnique.mockResolvedValue(null);

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true });
  });
});

describe("the tutor's payout minimum", () => {
  it("holds a statement while the tutor's unpaid total is below it", async () => {
    // Minimum 5,000.00; this draft is the only unpaid statement: 2,800.00.
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutMinimum: new Prisma.Decimal("5000.00") }));
    db.payout.findMany.mockResolvedValue([{ netAmount: new Prisma.Decimal("2800.00") }]);

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect((result as { error: string }).error).toMatch(/Held: .*₹5,000\.00.*₹2,800\.00/);
    expect(db.payout.updateMany).not.toHaveBeenCalled();
    expect(db.payout.findMany.mock.calls[0]![0].where).toEqual({
      tutorId: "tutor-1",
      currency: "INR",
      status: { in: ["draft", "approved"] },
    });
  });

  it("lets it through once earlier carried-forward statements take the total past it", async () => {
    // 2,800.00 now + 3,000.00 carried from September = 5,800.00 >= 5,000.00.
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutMinimum: new Prisma.Decimal("5000.00") }));
    db.payout.findMany.mockResolvedValue([
      { netAmount: new Prisma.Decimal("2800.00") },
      { netAmount: new Prisma.Decimal("3000.00") },
    ]);

    const result = await approvePayoutAction(form({ id: "payout-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.updateMany).toHaveBeenCalledTimes(1);
  });

  it("will not record a transfer below it, until the others are approved under the same transfer", async () => {
    db.payout.findUnique.mockResolvedValue(storedPayout({ status: "approved" }));
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutMinimum: new Prisma.Decimal("5000.00") }));
    const pay = () => markPayoutPaidAction(form({ id: "payout-1", reason: REASON, reference: "UTR99881234" }));

    // The second statement is still a draft: only 2,800.00 can travel.
    db.payout.findMany.mockResolvedValue([{ netAmount: new Prisma.Decimal("2800.00") }]);
    expect(((await pay()) as { error: string }).error).toMatch(/Held: .*₹5,000\.00.*₹2,800\.00/);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.payout.findMany.mock.calls[0]![0].where.OR).toEqual([
      { status: "approved" },
      { status: "paid", reference: "UTR99881234" },
    ]);

    db.payout.findMany.mockResolvedValue([
      { netAmount: new Prisma.Decimal("2800.00") },
      { netAmount: new Prisma.Decimal("3000.00") },
    ]);
    expect(((await pay()) as { message: string }).message).toMatch(/same reference/);
  });

  it("is reported by the run, which still drafts the statement", async () => {
    // After the run: the tutor's only unpaid statement is the new 2,800.00.
    db.tutor.findMany.mockResolvedValue([
      { id: "tutor-1", currency: "INR", payoutMinimum: new Prisma.Decimal("5000.00") },
    ]);
    db.payout.findMany.mockImplementation(async ({ where }: { where: { status?: unknown } }) =>
      where.status ? [{ tutorId: "tutor-1", currency: "INR", netAmount: new Prisma.Decimal("2800.00") }] : [],
    );

    const result = await runPayoutsAction(form({ periodStart: "2026-10-01", periodEnd: "2026-11-01" }));

    expect(db.payout.upsert).toHaveBeenCalledTimes(1);
    expect((result as { message: string }).message).toMatch(/1 held below the tutor's own payout minimum/);
  });
});

describe("marking paid", () => {
  const approved = () => db.payout.findUnique.mockResolvedValue(storedPayout({ status: "approved" }));

  it("pays the way the tutor asked when staff leave the method to them", async () => {
    approved();
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutMethod: "upi", payoutUpiId: "asha.rao@okhdfcbank" }));

    const result = await markPayoutPaidAction(form({ id: "payout-1", reason: REASON, reference: "UPI88123456" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.updateMany.mock.calls[0]![0].data).toMatchObject({ method: "upi", reference: "UPI88123456" });
  });

  it("refuses a bank transfer to a tutor with no account on file", async () => {
    approved();
    db.tutorBankAccount.findUnique.mockResolvedValue(null);

    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: REASON, reference: "UTR99881234", method: "bank" }),
    );

    expect((result as { error: string }).error).toMatch(/no bank account on file/);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("records a manual payment without a bank account", async () => {
    approved();
    db.tutorBankAccount.findUnique.mockResolvedValue(null);

    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: REASON, reference: "WIRE-2026-10", method: "manual" }),
    );

    expect(result).toMatchObject({ ok: true });
    expect(db.payout.updateMany.mock.calls[0]![0].data).toMatchObject({ method: "manual" });
  });

  it("refuses a method that is not one of the three", async () => {
    approved();
    const result = await markPayoutPaidAction(
      form({ id: "payout-1", reason: REASON, reference: "UTR99881234", method: "crypto" }),
    );
    expect(result).toEqual({ ok: false, error: "Choose bank, UPI or manual." });
  });
});

describe("the statement shows the payee masked", () => {
  it("names the method and the masked account, and why approval would refuse", async () => {
    db.tutor.findUnique.mockResolvedValue(
      tutorRow({ payoutUpiId: "asha.rao@okhdfcbank", payoutMinimum: new Prisma.Decimal("5000.00") }),
    );
    db.payout.findMany.mockResolvedValue([{ netAmount: new Prisma.Decimal("2800.00") }]);

    const view = await payoutStatement("payout-1");

    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.payee).toMatchObject({
      method: "Bank transfer",
      bank: "Asha Rao · HDFC Bank · ••••1234",
      upi: "as••••••@okhdfcbank",
      minimum: "₹5,000.00",
      revealable: true,
    });
    expect(view.payee.blockers.join(" ")).toMatch(/Held/);
    expect(JSON.stringify(view)).not.toContain("asha.rao@");
  });

  it("re-derives from this tutor's own package deliveries only", async () => {
    db.tuitionPackage.findMany.mockResolvedValue([{ id: "pkg-1", tutorId: "tutor-1", subject: "Physics" }]);

    await payoutStatement("payout-1");

    expect(db.tuitionPackage.findMany.mock.calls[0]![0].where).toEqual({ tutorId: { in: ["tutor-1"] } });
    expect(db.ledgerEntry.findMany.mock.calls[0]![0].where.refId).toEqual({ in: ["pkg-1"] });
  });
});

describe("revealing the account to pay it", () => {
  const withSecret = () =>
    db.tutorBankAccount.findUnique.mockResolvedValue({
      accountName: "Asha Rao",
      ifsc: "HDFC0001234",
      bankName: "HDFC Bank",
      secret: encryptAccountNumber("50100123451234", KEY),
    });

  it("logs the reveal first, then decrypts", async () => {
    withSecret();
    db.tutor.findUnique.mockResolvedValue(tutorRow({ payoutUpiId: "asha.rao@okhdfcbank" }));

    const result = await revealPayeeAction(form({ id: "payout-1", reason: REASON }));

    expect(order).toEqual(["log", "decrypt"]);

    expect(h.requireConfirmed).toHaveBeenCalledWith("payouts.manage", REASON);
    expect(h.recordReveal).toHaveBeenCalledWith({
      subjectType: "tutor",
      subjectId: "tutor-1",
      field: "payoutDestination",
      reason: REASON,
    });
    expect(result).toEqual({
      ok: true,
      accountName: "Asha Rao",
      accountNumber: "50100123451234",
      ifsc: "HDFC0001234",
      bankName: "HDFC Bank",
      upiId: "asha.rao@okhdfcbank",
      remaining: 49,
    });
  });

  it("refuses without a reason and reads nothing", async () => {
    withSecret();
    const result = await revealPayeeAction(form({ id: "payout-1", reason: "pay" }));

    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(h.recordReveal).not.toHaveBeenCalled();
    expect(db.tutorBankAccount.findUnique).not.toHaveBeenCalled();
  });

  it("does not log a reveal of nothing", async () => {
    db.tutorBankAccount.findUnique.mockResolvedValue(null);
    const result = await revealPayeeAction(form({ id: "payout-1", reason: REASON }));

    expect((result as { error: string }).error).toMatch(/nothing to reveal/);
    expect(h.recordReveal).not.toHaveBeenCalled();
  });

  it("never guesses when the key is wrong", async () => {
    withSecret();
    process.env.BANK_DETAILS_KEY = "22".repeat(32);

    const result = await revealPayeeAction(form({ id: "payout-1", reason: REASON }));

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/does not decrypt.*logged; nothing was shown/);
    expect(h.recordReveal).toHaveBeenCalledTimes(1);
  });
});

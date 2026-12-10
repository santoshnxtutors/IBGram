import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * The tutor's earnings and the payout run must count a payment the same way.
 *
 * The run counts a capture held after its invoice closed as nothing, a
 * payment that paid a taxed invoice without the tax, and a refunded one at what
 * is left once its refunds are off, nothing when all of it went back
 * (`payoutAmounts`). The
 * tutor's ledger, pay strip and statement page once read the plain amount, so
 * the statement page told a tutor we had paid them wrong when we had not. Both
 * real loaders run here over one mocked database (.env is live): the run drafts
 * the statement, and the tutor's side reads the same period back.
 */

const money = (value: string) => new Prisma.Decimal(value);
const PAID_AT = new Date("2026-10-05T10:00:00.000Z");

function payment(id: string, amount: string) {
  return {
    id,
    tutorId: "tutor-1",
    amount: money(amount),
    currency: "INR",
    customerName: "A parent",
    studentId: null,
    paidAt: PAID_AT,
    createdAt: PAID_AT,
    note: null,
  };
}

/** The period's paid payments: a plain one, one that paid a taxed invoice, one captured after its invoice was voided. */
const PAYMENTS = [payment("pay-plain", "2000.00"), payment("pay-taxed", "1180.00"), payment("pay-orphan", "1500.00")];

let stored: Record<string, unknown> | null = null;

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  invoice: { findMany: vi.fn() },
  auditLog: { findMany: vi.fn() },
  refund: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  tuitionPackage: { findMany: vi.fn(async () => []) },
  ledgerEntry: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  // No rules: the 20% global default prices both sides.
  commissionRule: { findMany: vi.fn(async () => []) },
  payout: { findMany: vi.fn(), upsert: vi.fn() },
  tutor: {
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => ({ id: "tutor-1", displayName: "Asha Rao", currency: "INR" })),
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn(), escalationRecipients: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "usr_1", accountType: "tutor" })) }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: async () => ({ staffId: "staff-1", username: "ravi" }),
  requireConfirmed: async () => ({ staffId: "staff-1", username: "ravi" }),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));

const { runPayoutsAction } = await import("@/app/admin/_lib/payout-actions");
const { earningsFor, isProblem, loadStatement } = await import("../t4-data");

beforeEach(() => {
  vi.clearAllMocks();
  stored = null;
  db.payment.findMany.mockResolvedValue(PAYMENTS);
  // 1,180.00 paid an invoice of 1,000.00 + 180.00 tax.
  db.invoice.findMany.mockResolvedValue([{ paymentId: "pay-taxed", tax: money("180.00") }]);
  // Nobody has refunded the late capture or used it for another invoice.
  db.auditLog.findMany.mockResolvedValue([{ metadata: { paymentId: "pay-orphan", invoiceStatus: "void" } }]);
  db.refund.findMany.mockResolvedValue([]);
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.payout.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => {
    stored = create;
    return { id: "payout-1" };
  });
  // The run finds no statement for the period; the statement page finds the one it drafted, since paid.
  db.payout.findMany.mockImplementation(async ({ where }: { where: { id?: string } }) =>
    where.id && stored
      ? [{ ...stored, id: "payout-1", status: "paid", method: "bank", reference: "UTR0001", paidAt: new Date("2026-11-03") }]
      : [],
  );
});

describe("a held capture and a taxed payment", () => {
  it("count the same in the tutor's earnings as in the payout run", async () => {
    const run = new FormData();
    run.append("periodStart", "2026-10-01");
    run.append("periodEnd", "2026-11-01");
    expect(await runPayoutsAction(run)).toMatchObject({ ok: true });

    // 2,000.00 + (1,180.00 - 180.00 tax); the 1,500.00 capture is held.
    expect(stored).toMatchObject({ grossAmount: "3000.00", commission: "600.00", netAmount: "2400.00", sessionCount: 2 });

    const { earnings } = await earningsFor(
      "tutor-1",
      new Date("2026-10-01T00:00:00.000Z"),
      new Date("2026-11-01T00:00:00.000Z"),
      "INR",
    );
    expect(earnings.map((row) => [row.id, row.gross.toFixed(2)])).toEqual([
      ["pay-plain", "2000.00"],
      ["pay-taxed", "1000.00"],
    ]);
  });

  it("leave the statement page with nothing to report", async () => {
    const run = new FormData();
    run.append("periodStart", "2026-10-01");
    run.append("periodEnd", "2026-11-01");
    await runPayoutsAction(run);

    const view = await loadStatement("payout-1");
    if (isProblem(view)) throw new Error(`Expected a statement, got "${view.problem}".`);

    expect(view.derived.grossAmount.toFixed(2)).toBe("3000.00");
    expect(view.problems).toEqual([]);
  });
});

describe("a refunded payment", () => {
  const period = () => {
    const run = new FormData();
    run.append("periodStart", "2026-10-01");
    run.append("periodEnd", "2026-11-01");
    return run;
  };
  const earned = async () =>
    (await earningsFor("tutor-1", new Date("2026-10-01T00:00:00.000Z"), new Date("2026-11-01T00:00:00.000Z"), "INR")).earnings.map(
      (row) => [row.id, new Prisma.Decimal(row.gross).toFixed(2)],
    );
  /** Refunds on file, answered as Postgres would: only those that still hold money. */
  const refunds = (...rows: [string, string, string][]) =>
    db.refund.findMany.mockImplementation(async ({ where }: { where: { status: { in: string[] } } }) =>
      rows
        .map(([paymentId, amount, status], index) => ({ id: `ref-${index + 1}`, paymentId, amount: money(amount), status }))
        .filter((row) => where.status.in.includes(row.status)),
    );

  beforeEach(() => {
    db.auditLog.findMany.mockResolvedValue([]);
  });

  it("is not drafted, and is not in the tutor's earnings, once all of it went back", async () => {
    db.payment.findMany.mockResolvedValue([payment("pay-full", "1000.00")]);
    db.invoice.findMany.mockResolvedValue([]);
    refunds(["pay-full", "1000.00", "settled"]);

    expect(await runPayoutsAction(period())).toEqual({
      ok: true,
      message: "No paid earnings in that period, so there is nothing to draft.",
    });
    expect(db.payout.upsert).not.toHaveBeenCalled();
    expect(await earned()).toEqual([]);
  });

  it("counts what is left of the rest, the same in the run and in the tutor's earnings", async () => {
    db.payment.findMany.mockResolvedValue([
      payment("pay-part", "2000.00"),
      payment("pay-flight", "1000.00"),
      payment("pay-declined", "1000.00"),
      payment("pay-taxed-part", "1180.00"),
    ]);
    // 1,180.00 paid an invoice of 1,000.00 + 180.00 tax.
    db.invoice.findMany.mockResolvedValue([{ paymentId: "pay-taxed-part", tax: money("180.00") }]);
    refunds(
      ["pay-part", "500.00", "settled"],
      // Approved, not sent yet: it still comes off.
      ["pay-flight", "400.00", "approved"],
      // Turned down: the money stays.
      ["pay-declined", "1000.00", "declined"],
      ["pay-taxed-part", "590.00", "settled"],
    );
    // That refund took 90.00 back out of tax, the rest out of commission and the tutor's share.
    db.ledgerEntry.findMany.mockImplementation(async ({ where }: { where: { refType?: string } }) =>
      where.refType === "Refund" ? [{ refId: "ref-4", debit: money("90.00") }] : [],
    );

    expect(await runPayoutsAction(period())).toMatchObject({ ok: true });
    // 1,500.00 + 600.00 + 1,000.00 + (1,180.00 - 180.00 - 500.00), at 20%.
    expect(stored).toMatchObject({ grossAmount: "3600.00", commission: "720.00", netAmount: "2880.00", sessionCount: 4 });

    expect(await earned()).toEqual([
      ["pay-part", "1500.00"],
      ["pay-flight", "600.00"],
      ["pay-declined", "1000.00"],
      ["pay-taxed-part", "500.00"],
    ]);
    const view = await loadStatement("payout-1");
    if (isProblem(view)) throw new Error(`Expected a statement, got "${view.problem}".`);
    expect(view.problems).toEqual([]);
  });
});

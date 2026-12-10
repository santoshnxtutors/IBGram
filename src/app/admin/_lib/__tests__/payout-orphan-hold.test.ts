import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Money captured after its invoice closed (voided, or paid another way) is
 * flagged `invoice.payment_orphaned` and may go straight back to the family.
 * The payout run used to count it like any payment, so the tutor's share went
 * out on the next run unless somebody had acted on the notice first. It is now
 * held until staff resolve it either way the notice offers, then counted.
 *
 * The real `payoutAmounts` runs; the database is mocked (.env is live).
 */

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  auditLog: { findMany: vi.fn() },
  invoice: { findMany: vi.fn() },
  refund: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  payout: { findMany: vi.fn(), upsert: vi.fn() },
  ledgerEntry: { findMany: vi.fn() },
  tutor: { findMany: vi.fn(async () => []) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn(), escalationRecipients: vi.fn() }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: async () => ({ staffId: "staff-1", username: "asha" }),
  requireConfirmed: async () => ({ staffId: "staff-1", username: "asha" }),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));

const { runPayoutsAction } = await import("../payout-actions");

const money = (value: string) => new Prisma.Decimal(value);

function payment(id: string, amount: string) {
  return {
    id,
    tutorId: "tutor-1",
    amount: money(amount),
    currency: "INR",
    paidAt: new Date("2026-10-05T10:00:00.000Z"),
    createdAt: new Date("2026-10-05T10:00:00.000Z"),
  };
}

type Refund = { amount: Prisma.Decimal; status: string };

/** What `payoutAmounts` reads back for the flagged payment: invoices it paid, refunds on it. */
function orphan(state: { invoices?: { id: string }[]; refunds?: Refund[] }) {
  return {
    invoices: (state.invoices ?? []).map(() => ({ paymentId: "pay-orphan", tax: money("0.00") })),
    refunds: (state.refunds ?? []).map((refund, index) => ({ id: `ref-${index + 1}`, paymentId: "pay-orphan", ...refund })),
  };
}

/** The flagged payment's state, read by `payoutAmounts`. */
let orphanState: ReturnType<typeof orphan>;

async function draftedGross(): Promise<string> {
  const result = await runPayoutsAction(
    (() => {
      const data = new FormData();
      data.append("periodStart", "2026-10-01");
      data.append("periodEnd", "2026-11-01");
      return data;
    })(),
  );
  expect(result).toMatchObject({ ok: true });
  return db.payout.upsert.mock.calls[0]![0].create.grossAmount;
}

beforeEach(() => {
  vi.clearAllMocks();
  orphanState = orphan({});
  db.payment.findMany.mockResolvedValue([payment("pay-1", "1500.00"), payment("pay-orphan", "2000.00")]);
  db.auditLog.findMany.mockResolvedValue([
    { metadata: { paymentId: "pay-orphan", orderId: "order_late", invoiceStatus: "void" } },
  ]);
  // No taxed invoice among them; the orphan's own, when a case gives it one.
  db.invoice.findMany.mockImplementation(async () => orphanState.invoices);
  // As Postgres answers it: only refunds that still hold money.
  db.refund.findMany.mockImplementation(async ({ where }: { where: { status: { in: string[] } } }) =>
    orphanState.refunds.filter((refund) => where.status.in.includes(refund.status)),
  );
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tutorLocation.findMany.mockResolvedValue([]);
  db.commissionRule.findMany.mockResolvedValue([]);
  db.payout.findMany.mockResolvedValue([]);
  db.payout.upsert.mockResolvedValue({ id: "payout-1" });
});

describe("the payout run and an orphaned capture", () => {
  it("leaves it out while nobody has acted on the notice", async () => {
    // Only the 1,500.00 payment is the tutor's.
    expect(await draftedGross()).toBe("1500.00");
    // Only flags written since the earliest payment in the period.
    expect(db.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          action: "invoice.payment_orphaned",
          entityType: "Invoice",
          createdAt: { gte: new Date("2026-10-05T10:00:00.000Z") },
        },
      }),
    );
  });

  it("counts it in full once it is used to mark another of the family's invoices paid", async () => {
    orphanState = orphan({ invoices: [{ id: "inv-2" }] });
    // 1,500.00 + 2,000.00.
    expect(await draftedGross()).toBe("3500.00");
  });

  it("counts what is left once a refund on it settles, and nothing after a full refund", async () => {
    orphanState = orphan({ refunds: [{ amount: money("2000.00"), status: "settled" }] });
    expect(await draftedGross()).toBe("1500.00");

    vi.clearAllMocks();
    db.payout.upsert.mockResolvedValue({ id: "payout-1" });
    orphanState = orphan({ refunds: [{ amount: money("500.00"), status: "settled" }] });
    // 1,500.00 + (2,000.00 - 500.00).
    expect(await draftedGross()).toBe("3000.00");
  });

  it("keeps all of it held while any refund on it is still on its way back", async () => {
    // Requested and not yet settled: the run once counted the whole 2,000.00 here.
    orphanState = orphan({ refunds: [{ amount: money("500.00"), status: "approved" }] });
    expect(await draftedGross()).toBe("1500.00");
    expect(db.refund.findMany).toHaveBeenCalledWith({
      where: { paymentId: { in: ["pay-1", "pay-orphan"] }, status: { in: ["requested", "approved", "processing", "settled"] } },
      select: { id: true, paymentId: true, amount: true, status: true },
    });

    // One settled, one still processing: still held, not 2,000.00 - 500.00.
    vi.clearAllMocks();
    db.payout.upsert.mockResolvedValue({ id: "payout-1" });
    orphanState = orphan({
      refunds: [
        { amount: money("500.00"), status: "settled" },
        { amount: money("500.00"), status: "processing" },
      ],
    });
    expect(await draftedGross()).toBe("1500.00");
  });
});

describe("the payout run and a taxed invoice", () => {
  it("counts a payment that paid a taxed invoice without the tax", async () => {
    db.auditLog.findMany.mockResolvedValue([]);
    // 1,500.00 paid an invoice of 1,320.00 + 180.00 tax: the tax is the authority's.
    db.invoice.findMany.mockResolvedValue([{ paymentId: "pay-1", tax: money("180.00") }]);

    // 1,320.00 + the other 2,000.00, no longer flagged.
    expect(await draftedGross()).toBe("3320.00");
    expect(db.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { paymentId: { in: ["pay-1", "pay-orphan"] }, status: "paid" } }),
    );
  });
});

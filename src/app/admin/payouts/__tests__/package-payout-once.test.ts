import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * A plan bought at checkout: one Payment that backs a TuitionPackage, whose
 * lessons are paid out as they are delivered. The run used to add the Payment
 * itself as an earning on top of the deliveries, paying every lesson twice.
 *
 * The payment mock honours `packages: { none: {} }` as Postgres would. The
 * tutor here is paid in USD and only through the package, so the statement's
 * currency has to come from the delivery rows, not default to INR.
 */

type Where = { packages?: { none?: object } };

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  payout: { findMany: vi.fn(), upsert: vi.fn() },
  ledgerEntry: { findMany: vi.fn() },
  // The run reports statements held below a tutor's payout minimum.
  tutor: { findMany: vi.fn(async () => []) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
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

const { runPayoutsAction } = await import("../../_lib/payout-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.payment.findMany.mockImplementation(async ({ where }: { where: Where }) =>
    where.packages?.none
      ? []
      : [
          {
            id: "pay_plan",
            tutorId: "tutor-1",
            amount: new Prisma.Decimal("400.00"),
            currency: "USD",
            paidAt: new Date("2026-10-02T10:00:00.000Z"),
            createdAt: new Date("2026-10-02T10:00:00.000Z"),
          },
        ],
  );
  db.ledgerEntry.findMany.mockResolvedValue([
    {
      id: "le-1",
      refId: "pkg_1",
      debit: "100.00",
      entryDate: new Date("2026-10-09T10:00:00.000Z"),
      txnId: "tsess_s1_d_1",
      currency: "USD",
    },
  ]);
  db.tuitionPackage.findMany.mockResolvedValue([{ id: "pkg_1", tutorId: "tutor-1", subject: "Physics" }]);
  db.tutorLocation.findMany.mockResolvedValue([]);
  db.commissionRule.findMany.mockResolvedValue([]);
  db.payout.findMany.mockResolvedValue([]);
  db.payout.upsert.mockResolvedValue({ id: "payout-1" });
});

describe("runPayoutsAction and a checkout plan", () => {
  it("pays the delivered lesson once, in the package's currency", async () => {
    const result = await runPayoutsAction(form({ periodStart: "2026-10-01", periodEnd: "2026-11-01" }));
    expect(result).toMatchObject({ ok: true });

    const written = db.payout.upsert.mock.calls[0]![0].create;
    expect(written.grossAmount).toBe("100.00");
    expect(written.sessionCount).toBe(1);
    expect(written.currency).toBe("USD");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Importing a settlement report, and closing a mismatch.
 *
 * The failures worth a test here are the ones that make the queue lie:
 *
 *   1. **A re-import must write nothing.** An operator who is unsure whether
 *      the first upload worked uploads it again; a queue with every row twice
 *      gets cleared by hand and stops being believed.
 *   2. **Both directions are persisted.** A payment we marked paid that never
 *      settled is the direction that overstates revenue, and it has no
 *      settlement line to hang off.
 *   3. **A mismatch cannot be closed by clicking.** Under eight characters of
 *      reason is refused, in words, before anything is written.
 *   4. **Amounts reach Prisma as strings.** Every figure below is the exact
 *      rupee string the column must receive — never a number.
 *   5. **Nothing throws.** A thrown server action reaches the browser as an
 *      opaque digest.
 */

const db = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
  settlementRecord: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));

const h = vi.hoisted(() => {
  class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  }
  return {
    AccessDeniedError,
    requireCapability: vi.fn(),
    mutateAs: vi.fn(),
    ctx: { staffId: "staff-1", userId: "user-1", username: "asha", level: "lead" },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  // The real one enforces the 8-character floor and the capability; replicated
  // here because that floor is what the resolve path is tested against.
  requireConfirmed: async (capability: string, reason: string) => {
    if ((reason ?? "").trim().length < 8) throw new h.AccessDeniedError(capability, "no-reason");
    return h.requireCapability(capability);
  },
  AccessDeniedError: h.AccessDeniedError,
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { importSettlementAction, resolveMismatchAction } = await import("../../_lib/reconcile-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const REPORT = [
  "settlement_id,payment_id,amount,settled_at",
  "setl_1,pay_A1,12000.00,2026-11-09",
  "setl_1,pay_B2,8500.50,2026-11-09",
].join("\n");

function paid(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    orderId: "order_A1",
    gatewayPaymentId: "pay_A1",
    amount: "12000.00",
    status: "paid",
    currency: "INR",
    paidAt: new Date("2026-11-06T00:00:00Z"),
    ...overrides,
  };
}

/** The rows handed to createMany, whatever shape the call took. */
function created(): Array<Record<string, unknown>> {
  const call = db.settlementRecord.createMany.mock.calls[0];
  return call ? (call[0] as { data: Array<Record<string, unknown>> }).data : [];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue(h.ctx);
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.payment.findMany.mockResolvedValue([
    paid(),
    paid({ id: "p2", orderId: "order_B2", gatewayPaymentId: "pay_B2", amount: "8500.50" }),
  ]);
  db.settlementRecord.findMany.mockResolvedValue([]);
  db.settlementRecord.createMany.mockImplementation(async (args: { data: unknown[] }) => ({
    count: args.data.length,
  }));
  db.settlementRecord.deleteMany.mockResolvedValue({ count: 0 });
  db.settlementRecord.updateMany.mockResolvedValue({ count: 1 });
});

describe("importSettlementAction", () => {
  it("reconciles a clean report and stores every line as a string", async () => {
    const result = await importSettlementAction(form({ report: REPORT }));

    expect(result).toMatchObject({ ok: true });
    expect((result as { run: { gatewayTotal: string; localTotal: string } }).run.gatewayTotal).toContain(
      // 12000.00 + 8500.50 = 20500.50
      "20,500.50",
    );
    expect((result as { run: { clean: boolean } }).run.clean).toBe(true);

    const rows = created();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      settlementRef: "setl_1",
      gatewayPaymentId: "pay_A1",
      amount: "12000.00",
      fee: "0.00",
      matchStatus: "matched",
    });
    // A string, not a number: the column is Decimal(12,2) and a float here is
    // the drift the whole money module exists to prevent.
    expect(typeof rows[0]!.amount).toBe("string");
    expect(rows[1]).toMatchObject({ gatewayPaymentId: "pay_B2", amount: "8500.50" });
  });

  it("queues an amount mismatch with the gateway's figure", async () => {
    db.payment.findMany.mockResolvedValue([
      paid(),
      // We recorded fifty paise less than the gateway settled.
      paid({ id: "p2", orderId: "order_B2", gatewayPaymentId: "pay_B2", amount: "8500.00" }),
    ]);

    const result = await importSettlementAction(form({ report: REPORT }));
    expect((result as { run: { mismatches: number } }).run.mismatches).toBe(1);

    const mismatch = created().find((row) => row.matchStatus === "amount_mismatch")!;
    expect(mismatch).toMatchObject({ gatewayPaymentId: "pay_B2", amount: "8500.50" });
  });

  it("queues a payment that never settled, which has no settlement line", async () => {
    db.payment.findMany.mockResolvedValue([
      paid(),
      paid({ id: "p2", orderId: "order_B2", gatewayPaymentId: "pay_B2", amount: "8500.50" }),
      // Paid here, absent from the report.
      paid({ id: "p3", orderId: "order_C3", gatewayPaymentId: "pay_C3", amount: "3000.00" }),
    ]);

    await importSettlementAction(form({ report: REPORT }));

    const unsettled = created().find((row) => row.matchStatus === "missing_at_gateway")!;
    expect(unsettled).toMatchObject({
      // Keyed on the order id, so re-importing cannot duplicate it even though
      // Postgres does not treat two NULL payment ids as equal.
      settlementRef: "unsettled:order_C3",
      amount: "3000.00",
    });
    // The derived direction is rebuilt each run, so a payment that has since
    // settled leaves the queue by itself.
    expect(db.settlementRecord.deleteMany).toHaveBeenCalledWith({
      where: {
        matchStatus: "missing_at_gateway",
        resolvedAt: null,
        orderId: { in: ["order_A1", "order_B2", "order_C3"] },
      },
    });
  });

  it("writes nothing on a re-import of the same report", async () => {
    db.settlementRecord.findMany.mockResolvedValue([
      { settlementRef: "setl_1", gatewayPaymentId: "pay_A1" },
      { settlementRef: "setl_1", gatewayPaymentId: "pay_B2" },
    ]);

    const result = await importSettlementAction(form({ report: REPORT }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { run: { created: number } }).run.created).toBe(0);
    expect(db.settlementRecord.createMany).not.toHaveBeenCalled();
  });

  it("still writes a NEW order-id-only line added to a batch already imported", async () => {
    // The dangerous shape: no payment id, so Postgres's unique index cannot
    // police it and the pre-read is the only guard. Keyed on the batch alone,
    // order_B2 below matched the key order_A1 had already put in the table and
    // the new mismatch was dropped in silence.
    db.settlementRecord.findMany.mockResolvedValue([
      { settlementRef: "setl_1", gatewayPaymentId: null, orderId: "order_A1" },
    ]);
    // No gateway payment id on either side, which is the only shape in which an
    // order-id-only report matches at all — `keyOf` prefers the payment id.
    db.payment.findMany.mockResolvedValue([
      paid({ gatewayPaymentId: null }),
      paid({ id: "p2", orderId: "order_B2", gatewayPaymentId: null, amount: "8500.50" }),
    ]);

    await importSettlementAction(
      form({
        report: [
          "settlement_id,order_id,amount,settled_at",
          "setl_1,order_A1,12000.00,2026-11-09",
          "setl_1,order_B2,8500.50,2026-11-09",
        ].join("\n"),
      }),
    );

    expect(created().map((row) => row.orderId)).toEqual(["order_B2"]);
  });

  it("writes an order-id-only line once when the report repeats it", async () => {
    db.payment.findMany.mockResolvedValue([paid({ gatewayPaymentId: null })]);
    await importSettlementAction(
      form({
        report: [
          "settlement_id,order_id,amount,settled_at",
          "setl_1,order_A1,12000.00,2026-11-09",
          "setl_1,order_A1,12000.00,2026-11-09",
        ].join("\n"),
      }),
    );
    expect(created()).toHaveLength(1);
  });

  it("leaves the settlement lag out of the payment window", async () => {
    await importSettlementAction(form({ report: REPORT }));

    const where = db.payment.findMany.mock.calls[0]![0].where as {
      OR: Array<{ status?: string; paidAt?: { gte: Date; lte: Date } }>;
    };
    const window = where.OR.find((clause) => clause.paidAt)!.paidAt!;
    // Newest settlement is 2026-11-09; minus the 3-day lag is 2026-11-06, so a
    // payment taken yesterday is not reported as missing at the gateway.
    expect(window.lte.toISOString()).toBe("2026-11-06T00:00:00.000Z");
    // 30 days before the oldest line.
    expect(window.gte.toISOString()).toBe("2026-10-10T00:00:00.000Z");
  });

  it("starts the window at paidFrom when the caller knows the report's real coverage", async () => {
    // The scheduled pull covers whole months; a payment that settled before
    // they began is not in them and must not be reported as never settled.
    const { runReconciliation } = await import("../run-reconciliation");
    const paidFrom = new Date("2026-11-03T18:30:00.000Z");
    await runReconciliation({
      lines: [
        { settlementRef: "setl_1", gatewayPaymentId: "pay_A1", orderId: null, amount: "12000.00", settledAt: new Date("2026-11-09T00:00:00Z") },
      ],
      ctx: h.ctx as never,
      paidFrom,
    });

    const where = db.payment.findMany.mock.calls[0]![0].where as {
      OR: Array<{ paidAt?: { gte: Date; lte: Date } }>;
    };
    expect(where.OR.find((clause) => clause.paidAt)!.paidAt!.gte).toEqual(paidFrom);
  });

  it("refuses an empty paste", async () => {
    await expect(importSettlementAction(form({ report: "   " }))).resolves.toMatchObject({ ok: false });
    expect(db.payment.findMany).not.toHaveBeenCalled();
  });

  it("names the parser's complaint when the whole file is unreadable", async () => {
    const result = await importSettlementAction(form({ report: "order_id,status\norder_A1,paid" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no settlement_id/);
  });

  it("explains a missing migration instead of throwing", async () => {
    db.payment.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const result = await importSettlementAction(form({ report: REPORT }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Phase 5 migration/);
  });
});

describe("resolveMismatchAction", () => {
  const OPEN = {
    id: "rec-1",
    settlementRef: "setl_1",
    matchStatus: "amount_mismatch",
    resolvedAt: null,
    resolvedById: null,
    resolution: null,
  };

  beforeEach(() => {
    db.settlementRecord.findUnique.mockResolvedValue(OPEN);
  });

  it("closes a mismatch with a typed kind and the written reason", async () => {
    const result = await resolveMismatchAction(
      form({
        id: "rec-1",
        resolution: "gateway_deduction",
        reason: "Razorpay held 50p as a platform fee — ticket FIN-221.",
      }),
    );

    expect(result).toMatchObject({ ok: true });
    // `resolvedAt: null` is in the WHERE, so a concurrent resolve cannot
    // overwrite the first person's reason.
    expect(db.settlementRecord.updateMany).toHaveBeenCalledWith({
      where: { id: "rec-1", resolvedAt: null },
      data: expect.objectContaining({
        resolvedById: "staff-1",
        resolution: "gateway_deduction: Razorpay held 50p as a platform fee — ticket FIN-221.",
      }),
    });
    // The reason reaches the audit row verbatim; that is the whole step-up.
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "settlement.resolve",
      reason: "Razorpay held 50p as a platform fee — ticket FIN-221.",
    });
  });

  it("refuses a one-word reason without writing anything", async () => {
    const result = await resolveMismatchAction(form({ id: "rec-1", resolution: "no_action", reason: "ok" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/8 characters/);
    expect(db.settlementRecord.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a resolution kind it does not recognise", async () => {
    const result = await resolveMismatchAction(
      form({ id: "rec-1", resolution: "whatever", reason: "A perfectly long sentence." }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(db.settlementRecord.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a line that matched, because there is nothing to explain", async () => {
    db.settlementRecord.findUnique.mockResolvedValue({ ...OPEN, matchStatus: "matched" });
    const result = await resolveMismatchAction(
      form({ id: "rec-1", resolution: "no_action", reason: "Looks fine to me, closing." }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(db.settlementRecord.updateMany).not.toHaveBeenCalled();
  });

  it("is a no-op on a row somebody else already resolved", async () => {
    db.settlementRecord.findUnique.mockResolvedValue({ ...OPEN, resolvedAt: new Date("2026-11-10") });
    const result = await resolveMismatchAction(
      form({ id: "rec-1", resolution: "no_action", reason: "Second look, still fine." }),
    );
    expect(result).toMatchObject({ ok: true, message: "Already resolved." });
    expect(db.settlementRecord.updateMany).not.toHaveBeenCalled();
  });

  it("writes nothing when the row is resolved between the read and the write", async () => {
    // The read above the write saw it open; somebody else closed it in between.
    // The guard is in the `where`, so the update matches no row, and the whole
    // transaction — audit entry included — rolls back rather than overwriting
    // the first person's reason with the second person's.
    db.settlementRecord.updateMany.mockResolvedValue({ count: 0 });
    const result = await resolveMismatchAction(
      form({ id: "rec-1", resolution: "no_action", reason: "Racing the other operator." }),
    );
    expect(result).toMatchObject({ ok: true, message: "Already resolved." });
  });

  it("stores no resolver id for the cutover owner, whose staff id is synthetic", async () => {
    // `env:` ids have no StaffMember row, and writing one into the foreign key
    // would fail the transaction for the account that holds every capability.
    h.requireCapability.mockResolvedValue({ ...h.ctx, staffId: "env:owner" });
    await resolveMismatchAction(
      form({ id: "rec-1", resolution: "written_off", reason: "Accepted as a loss, FIN-224." }),
    );
    expect(db.settlementRecord.updateMany.mock.calls[0]![0].data.resolvedById).toBeNull();
  });

  it("returns an error rather than throwing when the row has gone", async () => {
    db.settlementRecord.findUnique.mockResolvedValue(null);
    await expect(
      resolveMismatchAction(form({ id: "gone", resolution: "no_action", reason: "Tidying the queue." })),
    ).resolves.toMatchObject({ ok: false });
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.settlementRecord.findUnique.mockRejectedValue(new Error("connection terminated"));
    const result = await resolveMismatchAction(
      form({ id: "rec-1", resolution: "no_action", reason: "Tidying the queue." }),
    );
    expect(result).toMatchObject({ ok: false, error: "connection terminated" });
  });
});

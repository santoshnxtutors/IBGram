import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The daily settlement pull from the tick.
 *
 * What matters: it runs once per India day and no more, it retries a run that
 * never finished, it compares only payments the pulled months can answer for,
 * and without gateway keys it says so and writes nothing.
 */

const db = vi.hoisted(() => ({
  siteSetting: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
}));
const h = vi.hoisted(() => ({ razorpay: vi.fn(), razorpayKeys: vi.fn(), runReconciliation: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/lib/integrations/runtime", () => ({ razorpayKeys: h.razorpayKeys }));
vi.mock("../run-reconciliation", () => ({ runReconciliation: h.runReconciliation, SETTLEMENT_LAG_DAYS: 3 }));

const { sweepReconciliation, RECONCILE_SWEEP_KEY } = await import("../sweep");

/** Tuesday 8 December 2026, 10:00 in India. */
const NOW = new Date("2026-12-08T04:30:00.000Z");
/** Midnight 8 December in India. */
const TODAY = new Date("2026-12-07T18:30:00.000Z");

const recon = (id: string) => ({
  entity_id: id,
  type: "payment",
  order_id: `order_${id}`,
  amount: 450000,
  fee: 9000,
  tax: 1620,
  currency: "INR",
  settled_at: 1764900000,
  settlement_id: "setl_1",
});

beforeEach(() => {
  vi.clearAllMocks();
  h.razorpayKeys.mockResolvedValue({ keyId: "rzp_test", keySecret: "secret" });
  h.razorpay.mockResolvedValue({ items: [] });
  h.runReconciliation.mockResolvedValue({ lines: 1, mismatches: 0, created: 0, summary: "1 line reconciled." });
  db.siteSetting.findUnique.mockResolvedValue({ id: "row" });
  db.siteSetting.updateMany.mockResolvedValue({ count: 1 });
  db.siteSetting.update.mockResolvedValue({ id: "row" });
  db.siteSetting.create.mockResolvedValue({ id: "row" });
});

describe("sweepReconciliation", () => {
  it("pulls last month and this month, and compares payments from three days into last month", async () => {
    h.razorpay.mockImplementation(async (path: string) =>
      path.includes("month=12") ? { items: [recon("pay_1"), { type: "refund" }] } : { items: [] },
    );

    const out = await sweepReconciliation(NOW);

    expect(out).toMatchObject({ ran: true, fetched: 2, created: 0 });
    const paths = h.razorpay.mock.calls.map(([path]) => path as string);
    expect(paths).toEqual([
      expect.stringContaining("year=2026&month=11"),
      expect.stringContaining("year=2026&month=12"),
    ]);

    const [input] = h.runReconciliation.mock.calls[0]!;
    expect(input.lines).toHaveLength(1);
    expect(input.ignored).toBe(1);
    // 1 November in India plus the settlement lag.
    expect(input.paidFrom).toEqual(new Date("2026-11-03T18:30:00.000Z"));
    expect(input.ctx.staffId).toMatch(/^env:/);

    expect(db.siteSetting.update).toHaveBeenCalledWith({
      where: { key: RECONCILE_SWEEP_KEY },
      data: { value: expect.objectContaining({ ok: true }) },
    });
  });

  it("wraps January back to December of the year before", async () => {
    await sweepReconciliation(new Date("2027-01-02T04:30:00.000Z"));

    const paths = h.razorpay.mock.calls.map(([path]) => path as string);
    expect(paths[0]).toContain("year=2026&month=12");
    expect(paths[1]).toContain("year=2027&month=1");
  });

  it("runs once a day: claimable only if last written before today, or unfinished for an hour", async () => {
    db.siteSetting.updateMany.mockResolvedValue({ count: 0 });

    const out = await sweepReconciliation(NOW);

    expect(out).toEqual({ ran: false, note: "Today's reconciliation has already run." });
    expect(h.razorpay).not.toHaveBeenCalled();
    const [claim] = db.siteSetting.updateMany.mock.calls[0]!;
    expect(claim.where.OR).toEqual([
      { updatedAt: { lt: TODAY } },
      { value: { path: ["ok"], equals: false }, updatedAt: { lt: new Date(NOW.getTime() - 60 * 60_000) } },
    ]);
  });

  it("creates the row on the very first run, and loses quietly to a sweep that created it first", async () => {
    db.siteSetting.findUnique.mockResolvedValue(null);
    expect((await sweepReconciliation(NOW)).ran).toBe(true);
    expect(db.siteSetting.create).toHaveBeenCalledTimes(1);

    db.siteSetting.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    h.razorpay.mockClear();
    expect((await sweepReconciliation(NOW)).ran).toBe(false);
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("writes nothing and claims nothing without gateway keys", async () => {
    h.razorpayKeys.mockResolvedValue(null);

    const out = await sweepReconciliation(NOW);

    expect(out.ran).toBe(false);
    expect(out.ran === false && out.note).toMatch(/credentials are not set/);
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
    expect(h.runReconciliation).not.toHaveBeenCalled();
  });

  it("never throws, and leaves the claim unfinished so a later sweep retries", async () => {
    h.razorpay.mockRejectedValue(new Error("Razorpay request failed (502)"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const out = await sweepReconciliation(NOW);
    quiet.mockRestore();

    expect(out).toEqual({ ran: false, note: "The daily reconciliation failed: Razorpay request failed (502)" });
    expect(db.siteSetting.update).not.toHaveBeenCalled();
  });
});

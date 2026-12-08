import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 14: a student's refund request becomes a `Refund` row in `requested`
 * (the approval queue's input), one open row per payment, with the reason
 * required — and before the migration it is the thread alone, as it was.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = vi.hoisted(() => ({
  thread: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  message: { create: vi.fn() },
  refund: { findFirst: vi.fn(), create: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => ops),
}));

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  loadStudentPackageTerms: vi.fn(),
  columnReady: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/razorpay", () => ({ razorpay: vi.fn() }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: h.columnReady }));
vi.mock("@/lib/student/payments", () => ({
  loadStudentPackageTerms: h.loadStudentPackageTerms,
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { requestPackageRefund } = await import("../actions");

const PACKAGE = {
  id: "pkg_1",
  subject: "IB HL Maths",
  tutorId: "tut_1",
  tutorName: "A Tutor",
  sessionsTotal: 10,
  sessionsUsed: 4,
  ratePerSession: "1000.00",
  currency: "INR",
  status: "active",
  startsAt: new Date(Date.now() - 3 * 86_400_000),
  paymentId: "pay_1",
};

const ask = (note = "The timings stopped working for us.") =>
  requestPackageRefund({ packageId: "pkg_1", timeZone: "Asia/Kolkata", note });

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "stu_1" });
  h.loadStudentPackageTerms.mockResolvedValue({ migrated: true, packages: [PACKAGE], requests: [], refundDeskReady: true, now: Date.now() });
  h.columnReady.mockResolvedValue(true);
  db.thread.findFirst.mockResolvedValue(null);
  db.thread.create.mockResolvedValue({ id: "thr_1" });
  db.refund.findFirst.mockResolvedValue(null);
  db.refund.create.mockResolvedValue({ id: "ref_1" });
  db.auditLog.create.mockResolvedValue({});
});

describe("requestPackageRefund", () => {
  it("refuses a second request once a refund on the payment is approved", async () => {
    db.refund.findFirst.mockImplementation(async ({ where }: { where: { status: { in: string[] } } }) =>
      where.status.in.includes("requested") ? null : { id: "ref_settled" },
    );
    const result = await ask();
    expect(result.ok).toBe(false);
    expect(db.refund.create).not.toHaveBeenCalled();
    expect(db.message.create).not.toHaveBeenCalled();
  });

  it("refuses without a reason, before anything is written", async () => {
    const result = await ask("   ");
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/why you are asking/);
    expect(db.thread.create).not.toHaveBeenCalled();
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("raises a requested Refund on the package's payment, attributed to the student", async () => {
    const result = await ask();
    expect(result).toEqual({ ok: true, alreadyOpen: false });
    expect(db.refund.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentId: "pay_1",
          amount: "6000.00",
          currency: "INR",
          status: "requested",
          source: "student",
          requestedByUserId: "stu_1",
          reason: "The timings stopped working for us.",
        }),
      }),
    );
  });

  it("keeps one open request per payment", async () => {
    // Open = still "requested"; the up-front check for an approved refund finds none.
    db.refund.findFirst.mockImplementation(async ({ where }: { where: { status: { in: string[] } } }) =>
      where.status.in.includes("requested") ? { id: "ref_open" } : null,
    );
    const result = await ask();
    expect(result).toEqual({ ok: true, alreadyOpen: true });
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("falls back to the written thread alone before phase14 is applied", async () => {
    h.columnReady.mockResolvedValue(false);
    const result = await ask();
    expect(result.ok).toBe(true);
    expect(db.message.create).toHaveBeenCalled();
    expect(db.refund.create).not.toHaveBeenCalled();
  });
});

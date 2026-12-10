import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A late cancel or move stores its note on the class, and that note names no
 * amount. Staff without money access read `cancellationNote` on the admin
 * session page, and at a 50% fee the amount is half the class value. The
 * amount goes in `cancellationFee`, and the student still reads it in the reply.
 */

const MONEY = /[₹$€£]|\b[A-Z]{3}\s?\d|\d[\d,]*\.\d{2}/;
const HOUR = 3_600_000;

const db = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    teachingSession: { updateMany: vi.fn() },
    ledgerEntry: { createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    getServerUser: vi.fn(),
    syncDemoFromSession: vi.fn(),
    prisma: {
      teachingSession: { findFirst: vi.fn() },
      eventLog: { create: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: db.getServerUser }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: db.syncDemoFromSession }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: async () => false }));
vi.mock("@/lib/automation/emit", () => ({ emitLowBalance: vi.fn() }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: vi.fn() }));
vi.mock("@/lib/settings/store", () => ({
  activeCancellationPolicy: async () => ({ freeHours: 24, lateFeePercent: 50, consumesSession: false }),
}));
vi.mock("@/lib/student/classes-loader", () => ({ HOMEWORK_DONE: "homework.done", HOMEWORK_UNDONE: "homework.undone" }));
vi.mock("@/lib/student/open-hours", () => ({
  openHoursBetween: async () => ({ grid: [{}] }),
  bookedBetween: async () => [],
}));
vi.mock("@/lib/tutor/availability", async (original) => ({
  ...(await original<typeof import("@/lib/tutor/availability")>()),
  checkBooking: () => ({ ok: true }),
}));

const { cancelClassAction, rescheduleClassAction } = await import("../actions");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

/** What the transaction wrote to the class. */
const stored = () => db.tx.teachingSession.updateMany.mock.calls[0]![0].data;

beforeEach(() => {
  vi.clearAllMocks();
  db.getServerUser.mockResolvedValue({ id: "u-1" });
  // Five hours ahead, inside the 24-hour window: 50% of ₹1,500.00 is due.
  db.prisma.teachingSession.findFirst.mockResolvedValue({
    id: "s-1",
    tutorId: "t-1",
    subject: "IB Physics HL",
    scheduledAt: new Date(Date.now() + 5 * HOUR),
    durationMinutes: 60,
    status: "scheduled",
    packageId: "p-1",
    tutor: { userId: "tu-1" },
    package: { ratePerSession: "1500.00", currency: "INR" },
  });
  db.prisma.eventLog.create.mockResolvedValue({});
  db.tx.$queryRaw.mockResolvedValue([]);
  db.tx.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.tx.ledgerEntry.createMany.mockResolvedValue({ count: 2 });
  db.tx.auditLog.create.mockResolvedValue({});
  db.syncDemoFromSession.mockResolvedValue(undefined);
});

describe("a late cancel", () => {
  it("puts the fee in its column and keeps the amount out of the note", async () => {
    const result = await cancelClassAction(
      form({ id: "s-1", kind: "session", quotedFeeMinor: "75000", note: "Exam clash" }),
    );

    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("₹750.00 has been charged") });
    expect(stored().cancellationFee).toBe("750.00");
    expect(stored().cancellationNote).toMatch(
      /^Cancelling this class now is inside the 24-hour notice period — you are giving \d+ hours\. You will be charged 50% of the class value\. — Exam clash$/,
    );
    expect(stored().cancellationNote).not.toMatch(MONEY);
  });

  it("closes a linked demo booking without the amount either", async () => {
    // With no typed note the booking's reason is the window sentence, and the
    // demo desk shows it to staff the same way.
    await cancelClassAction(form({ id: "s-1", kind: "session", quotedFeeMinor: "75000", note: "" }));

    const reason = db.syncDemoFromSession.mock.calls[0]![2].reason as string;
    expect(reason).toContain("50% of the class value");
    expect(reason).not.toMatch(MONEY);
  });
});

describe("a late move", () => {
  it("puts the fee in its column and keeps the amount out of the note", async () => {
    const to = new Date(Date.now() + 72 * HOUR).toISOString();
    const result = await rescheduleClassAction(form({ id: "s-1", to, quotedFeeMinor: "75000" }));

    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("₹750.00 has been charged") });
    expect(stored().cancellationFee).toBe("750.00");
    expect(stored().cancellationNote).toMatch(/^Moved late\. Moving this class now is inside the 24-hour notice period/);
    expect(stored().cancellationNote).not.toMatch(MONEY);
  });
});

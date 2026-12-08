import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A student cancelling a class with no package behind it, which is the path
 * every Studio demo takes: a demo's class has no package, so it has no price.
 *
 * The class and its demo booking are two rows. They were written one after the
 * other outside any transaction, so a pool timeout between the two left the
 * class cancelled and the booking Confirmed. The retry was then refused as
 * "already cancelled", and the reminders went out for a class the family had
 * cancelled. Prisma is mocked here, so these pin that both writes go through
 * ONE transaction client and that a failure escapes it. The rollback itself is
 * Postgres's job.
 */

const db = vi.hoisted(() => {
  const tx = { teachingSession: { updateMany: vi.fn() } };
  return {
    tx,
    getServerUser: vi.fn(),
    syncDemoFromSession: vi.fn(),
    columnReady: vi.fn(),
    prisma: {
      teachingSession: { findFirst: vi.fn(), updateMany: vi.fn() },
      eventLog: { create: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: db.getServerUser }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: db.syncDemoFromSession }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: db.columnReady }));
vi.mock("@/lib/automation/emit", () => ({ emitLowBalance: vi.fn() }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("@/lib/student/classes-loader", () => ({ HOMEWORK_DONE: "homework.done", HOMEWORK_UNDONE: "homework.undone" }));

const { cancelClassAction } = await import("../actions");

function cancelForm(): FormData {
  const form = new FormData();
  form.set("id", "s-1");
  form.set("kind", "session");
  form.set("quotedFeeMinor", "0");
  form.set("note", "");
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.getServerUser.mockResolvedValue({ id: "u-1" });
  db.prisma.teachingSession.findFirst.mockResolvedValue({
    id: "s-1",
    subject: "IB Physics HL",
    scheduledAt: new Date("2099-01-01T10:00:00.000Z"),
    status: "scheduled",
    packageId: null,
    package: null,
  });
  db.prisma.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.prisma.eventLog.create.mockResolvedValue({});
  db.tx.teachingSession.updateMany.mockResolvedValue({ count: 1 });
  db.syncDemoFromSession.mockResolvedValue(undefined);
  db.columnReady.mockResolvedValue(false);
});

describe("cancelling a class with no package", () => {
  it("cancels the class and closes its demo booking through one transaction", async () => {
    const result = await cancelClassAction(cancelForm());

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(db.tx.teachingSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s-1", studentId: "u-1", status: "scheduled" } }),
    );
    expect(db.syncDemoFromSession).toHaveBeenCalledWith(db.tx, "s-1", {
      endedAs: "cancelled",
      at: expect.any(Date),
      reason: "Cancelled by the student.",
    });
    expect(db.prisma.teachingSession.updateMany, "the class was written outside the transaction").not.toHaveBeenCalled();
  });

  it("fails the whole cancel when the booking cannot be closed, so the retry can finish it", async () => {
    db.syncDemoFromSession.mockRejectedValue(new Error("Timed out fetching a new connection from the connection pool."));

    expect(await cancelClassAction(cancelForm())).toEqual({
      ok: false,
      error: "We could not cancel this class just now. Nothing has changed — please try again.",
    });
    // The class was written only inside the transaction that failed, so it is
    // rolled back and still scheduled when the student tries again.
    expect(db.tx.teachingSession.updateMany).toHaveBeenCalledTimes(1);
    expect(db.prisma.teachingSession.updateMany).not.toHaveBeenCalled();
  });

  it("says the class changed, and leaves the booking alone, when somebody got there first", async () => {
    db.tx.teachingSession.updateMany.mockResolvedValue({ count: 0 });

    expect(await cancelClassAction(cancelForm())).toEqual({
      ok: false,
      error: "This class changed while you were looking at it. Reload and try again.",
    });
    expect(db.syncDemoFromSession).not.toHaveBeenCalled();
  });

  it("records that the student cancelled, once the phase14 column exists", async () => {
    db.columnReady.mockResolvedValue(true);
    await cancelClassAction(cancelForm());
    expect(db.tx.teachingSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cancelledBy: "student" }) }),
    );
  });

  it("leaves the attribution out before the migration, so the cancel still goes through", async () => {
    const result = await cancelClassAction(cancelForm());
    expect(result.ok).toBe(true);
    const data = db.tx.teachingSession.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("cancelledBy");
  });
});

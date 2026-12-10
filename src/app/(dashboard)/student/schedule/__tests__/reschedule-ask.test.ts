import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Ask to move this class" raised a new staff follow-up on every press. One
 * open ask per class now: the second press is told it is already in hand, and
 * no second work item or event is written. The check and the insert share an
 * advisory lock, so two tabs cannot both miss each other's row.
 */

const db = vi.hoisted(() => {
  const tx = { $executeRaw: vi.fn(), workItem: { findFirst: vi.fn(), create: vi.fn() } };
  return {
    tx,
    getServerUser: vi.fn(),
    prisma: {
      teachingSession: { findFirst: vi.fn() },
      demoBooking: { findFirst: vi.fn() },
      eventLog: { create: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: db.getServerUser }));
vi.mock("@/lib/studio/demo-booking", () => ({ syncDemoFromSession: vi.fn() }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: vi.fn() }));
vi.mock("@/lib/automation/emit", () => ({ emitLowBalance: vi.fn() }));
vi.mock("@/lib/settings/store", () => ({ activeCancellationPolicy: vi.fn() }));
vi.mock("@/lib/student/classes-loader", () => ({ HOMEWORK_DONE: "homework.done", HOMEWORK_UNDONE: "homework.undone" }));

const { requestRescheduleAction } = await import("../actions");

function ask(): FormData {
  const form = new FormData();
  form.set("id", "s-1");
  form.set("kind", "session");
  form.set("note", "Clashes with a mock exam");
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.getServerUser.mockResolvedValue({ id: "u-1", accountType: "student" });
  db.prisma.teachingSession.findFirst.mockResolvedValue({ subject: "IB Physics HL" });
  db.prisma.eventLog.create.mockResolvedValue({});
});

describe("asking to move a class", () => {
  it("raises one follow-up, then answers a second press without raising another", async () => {
    db.tx.workItem.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "w-1" });

    const first = await requestRescheduleAction(ask());
    const second = await requestRescheduleAction(ask());

    expect(first.ok && second.ok).toBe(true);
    expect(second).toMatchObject({ message: expect.stringContaining("already asked") });
    expect(db.tx.workItem.create).toHaveBeenCalledTimes(1);
    expect(db.tx.workItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ subjectType: "TeachingSession", subjectId: "s-1", status: { in: ["open", "blocked"] } }),
      }),
    );
    expect(db.tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(db.prisma.eventLog.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a tutor account", async () => {
    db.getServerUser.mockResolvedValue({ id: "u-1", accountType: "tutor" });

    expect((await requestRescheduleAction(ask())).ok).toBe(false);
    expect(db.prisma.teachingSession.findFirst).not.toHaveBeenCalled();
  });
});

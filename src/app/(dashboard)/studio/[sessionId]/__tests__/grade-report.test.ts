import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `reportGradeAction` carries the browser's network reading beside its grade.
 * A public POST, so the reading is validated; and written apart from the
 * grade, so a database without the phase15/110 columns still keeps the grade.
 */

const db = vi.hoisted(() => ({
  seat: { userId: "student-1", role: "student", invisible: false, removed: false } as Record<string, unknown> | null,
  writes: [] as Array<Record<string, unknown>>,
  failNetwork: null as null | Error,
}));

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: {
      findUnique: vi.fn(async () => db.seat),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (!("connectionGrade" in data) && db.failNetwork) throw db.failNetwork;
        db.writes.push(data);
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => (db.seat ? { id: db.seat.userId } : null)) }));
vi.mock("@/lib/studio/join", () => ({ endStudio: vi.fn(), leaveStudio: vi.fn() }));

const { reportGradeAction } = await import("../actions");

beforeEach(() => {
  db.seat = { userId: "student-1", role: "student", invisible: false, removed: false };
  db.writes = [];
  db.failNetwork = null;
});

describe("reportGradeAction", () => {
  it("keeps the grade, then whether the line was relayed and how much it lost", async () => {
    await reportGradeAction({ roomId: "room-1", grade: "poor", network: { relayed: true, packetLossPercent: 7.5 } });
    expect(db.writes).toEqual([{ connectionGrade: "poor" }, { relayed: true, packetLossPercent: 7.5 }]);
  });

  it("writes only the half of the reading the browser had", async () => {
    await reportGradeAction({ roomId: "room-1", grade: "good", network: { relayed: null, packetLossPercent: 0.4 } });
    expect(db.writes).toEqual([{ connectionGrade: "good" }, { packetLossPercent: 0.4 }]);
  });

  it("keeps the grade and drops a reading that is not one", async () => {
    await reportGradeAction({ roomId: "room-1", grade: "fair", network: { relayed: "yes", packetLossPercent: 400 } });
    expect(db.writes).toEqual([{ connectionGrade: "fair" }]);
  });

  it("keeps the grade on a database without the network columns", async () => {
    db.failNetwork = Object.assign(new Error("column does not exist"), { code: "P2022" });
    await expect(
      reportGradeAction({ roomId: "room-1", grade: "good", network: { relayed: false, packetLossPercent: 0 } }),
    ).resolves.toBeUndefined();
    expect(db.writes).toEqual([{ connectionGrade: "good" }]);
  });

  it("does not swallow any other database failure", async () => {
    db.failNetwork = new Error("connection reset");
    await expect(
      reportGradeAction({ roomId: "room-1", grade: "good", network: { relayed: false, packetLossPercent: 0 } }),
    ).rejects.toThrow("connection reset");
  });

  it("writes nothing for somebody without a seat", async () => {
    db.seat = null;
    await reportGradeAction({ roomId: "room-1", grade: "good", network: { relayed: false, packetLossPercent: 0 } });
    expect(db.writes).toEqual([]);
  });
});

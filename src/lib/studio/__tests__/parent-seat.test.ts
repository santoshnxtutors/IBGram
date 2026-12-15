import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A parent's seat in their child's class: only for a child the family rules
 * grant them, never for an in-person class, the same refusal for a class that
 * is not theirs as for one that does not exist — and a seat, not a way in:
 * the parent still knocks (`needsAdmission`). And it lasts only as long as the
 * grant that earned it.
 */

const db = vi.hoisted(() => ({
  session: null as null | { studentId: string | null; mode: string | null },
  children: [] as Array<{ studentId: string; allowed: string[] }>,
  seats: [] as Array<Record<string, unknown>>,
  provisioned: [] as string[],
  notMigrated: false,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    teachingSession: { findUnique: vi.fn(async () => db.session) },
    studioRoom: { findUnique: vi.fn(async () => (db.session ? { session: db.session } : null)) },
    studioParticipant: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        db.seats.push(...data);
        return { count: data.length };
      }),
    },
  },
}));
vi.mock("@/lib/student/payments", () => ({
  VIEW_SCOPES: { classes: ["classes", "attendance"] },
  canOpen: (child: { allowed: string[] }, needs: string[]) => needs.every((key) => child.allowed.includes(key)),
  loadChildren: vi.fn(async () => db.children),
}));
vi.mock("../provision", () => ({
  ensureStudioRoom: vi.fn(async (sessionId: string) => {
    db.provisioned.push(sessionId);
    return db.notMigrated ? { ok: false, notMigrated: true } : { ok: true, roomId: "room-1" };
  }),
  isStudioNotMigrated: () => false,
}));

const { parentMayStay, seatParent } = await import("../parent-seat");
const { needsAdmission } = await import("../tokens");
const { loadChildren } = await import("@/lib/student/payments");

beforeEach(() => {
  db.session = { studentId: "child-1", mode: "online" };
  db.children = [{ studentId: "child-1", allowed: ["classes", "attendance", "money"] }];
  db.seats = [];
  db.provisioned = [];
  db.notMigrated = false;
});

describe("seatParent", () => {
  it("seats a linked parent in their child's class as a parent, who still knocks", async () => {
    expect(await seatParent("sess-1", "parent-1")).toEqual({ ok: true });
    expect(db.seats).toEqual([{ roomId: "room-1", userId: "parent-1", role: "parent" }]);
    expect(needsAdmission({ role: "parent" })).toBe(true);
  });

  it("gives the same refusal for another family's class and a class that does not exist, and provisions nothing", async () => {
    db.children = [{ studentId: "someone-else", allowed: ["classes", "attendance"] }];
    const theirs = await seatParent("sess-1", "parent-1");
    db.session = null;
    const missing = await seatParent("nope", "parent-1");

    expect(theirs).toEqual(missing);
    expect(theirs).toEqual({ ok: false, reason: "refused" });
    expect(db.provisioned).toEqual([]);
    expect(db.seats).toEqual([]);
  });

  it("refuses a grant without the classes scope, an in-person class, and the student themselves", async () => {
    db.children = [{ studentId: "child-1", allowed: ["money"] }];
    expect((await seatParent("sess-1", "parent-1")).ok).toBe(false);

    db.children = [{ studentId: "child-1", allowed: ["classes", "attendance"] }];
    db.session = { studentId: "child-1", mode: "in-person" };
    expect((await seatParent("sess-1", "parent-1")).ok).toBe(false);

    db.session = { studentId: "child-1", mode: "online" };
    expect((await seatParent("sess-1", "child-1")).ok).toBe(false);
    expect(db.seats).toEqual([]);
  });

  it("says so on a database without the Studio tables", async () => {
    db.notMigrated = true;
    expect(await seatParent("sess-1", "parent-1")).toEqual({ ok: false, reason: "not-migrated" });
  });
});

describe("parentMayStay", () => {
  // A room of its own per test: a yes is kept for a minute.
  beforeEach(() => {
    vi.mocked(loadChildren).mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds while the link does, and asks for it once a minute", async () => {
    expect(await parentMayStay("stay-1", "parent-1")).toBe(true);
    expect(await parentMayStay("stay-1", "parent-1")).toBe(true);
    expect(loadChildren).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 60_000);
    expect(await parentMayStay("stay-1", "parent-1")).toBe(true);
    expect(loadChildren).toHaveBeenCalledTimes(2);
  });

  it("ends within the minute of the parent leaving the family, or losing the classes scope", async () => {
    expect(await parentMayStay("stay-2", "parent-1")).toBe(true);
    db.children = [];
    vi.setSystemTime(Date.now() + 60_000);
    expect(await parentMayStay("stay-2", "parent-1")).toBe(false);

    // A no is not kept: given back, it works on the next call.
    db.children = [{ studentId: "child-1", allowed: ["classes", "attendance"] }];
    expect(await parentMayStay("stay-2", "parent-1")).toBe(true);

    db.children = [{ studentId: "child-1", allowed: ["money"] }];
    vi.setSystemTime(Date.now() + 60_000);
    expect(await parentMayStay("stay-2", "parent-1")).toBe(false);
  });

  it("says nothing for one parent or one room on the strength of another", async () => {
    expect(await parentMayStay("stay-3", "parent-1")).toBe(true);
    db.children = [];
    expect(await parentMayStay("stay-3", "parent-2")).toBe(false);
    expect(await parentMayStay("stay-4", "parent-1")).toBe(false);
  });

  it("is a no for a room that does not exist", async () => {
    db.session = null;
    expect(await parentMayStay("stay-5", "parent-1")).toBe(false);
  });
});

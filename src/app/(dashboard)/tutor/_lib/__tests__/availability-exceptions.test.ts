import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One-day changes to the weekly grid, from the form to the preview.
 *
 * `windowsOn` has applied `exceptions` since it was written, and no caller
 * passed any: there was no table, no form and no loader, so the override
 * branch was dead code that its own tests kept looking alive. What matters now
 * is the path around it:
 *
 *   1. **The loader passes them.** An extra Saturday shows in the preview the
 *      tutor checks, which is the same function a booking is judged by.
 *   2. **A missing table turns the feature off, not the page.** The weekly
 *      grid works without it, so the editor must still load and say why the
 *      one-day form is not there — by Prisma CODE, never message text.
 *   3. **The save refuses in words what the table's CHECKs would refuse as a
 *      raw Postgres error**: an open day with no hours, half a time range,
 *      an unpadded clock, an end before its start.
 *   4. **The tutor comes from the session.** Writes carry the signed-in
 *      tutor's id, and a removal names it too, so another tutor's change id
 *      typed into the form reads as gone rather than being deleted.
 */

const db = {
  tutor: { findFirst: vi.fn() },
  tutorAvailability: { findFirst: vi.fn(), findMany: vi.fn() },
  teachingHoliday: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
};

const h = { getServerUser: vi.fn() };

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/studio/doubts", () => ({ doubtsForSessions: vi.fn(), homeworkFrom: vi.fn() }));

const { loadAvailability } = await import("../t3-data");
const { removeAvailabilityExceptionAction, saveAvailabilityExceptionAction } = await import("../exception-actions");

const ZONE = "Asia/Kolkata";
const SCOPE = {
  tutorId: "tutor-row-1",
  userId: "user-1",
  displayName: "Priya Menon",
  timezone: ZONE,
  currency: "INR",
  hourlyRate: null,
};
/** Monday 2027-03-01, 11:30 in Kolkata. The Saturday below is in the preview. */
const NOW = new Date("2027-03-01T06:00:00.000Z");

/** Tuesdays only. Nothing on a Saturday. */
const TUESDAY = {
  id: "slot-1",
  dayOfWeek: 2,
  startTime: "16:00",
  endTime: "18:00",
  timezone: ZONE,
  mode: "online",
  isActive: true,
  effectiveFrom: null,
  effectiveTo: null,
};

const EXTRA_SATURDAY = {
  id: "chg-1",
  date: new Date("2027-03-06T00:00:00.000Z"),
  kind: "open",
  startTime: "09:00",
  endTime: "11:00",
  timezone: ZONE,
  note: "Mock exam week",
};

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const change = (over: Record<string, string> = {}) =>
  form({ date: "2099-03-06", kind: "open", startTime: "09:00", endTime: "11:00", timezone: ZONE, note: "", ...over });

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "user-1", accountType: "tutor" });
  db.tutor.findFirst.mockResolvedValue({ id: "tutor-row-1", displayName: "Priya Menon", currency: "INR", hourlyRate: null });
  db.tutorAvailability.findFirst.mockResolvedValue({ timezone: ZONE });
  db.tutorAvailability.findMany.mockResolvedValue([TUESDAY]);
  db.teachingHoliday.findMany.mockResolvedValue([]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([EXTRA_SATURDAY]);
  db.tutorAvailabilityException.create.mockResolvedValue({ id: "chg-9" });
  db.tutorAvailabilityException.deleteMany.mockResolvedValue({ count: 1 });
  db.auditLog.create.mockResolvedValue({ id: "log-1" });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => work(db));
});

describe("loadAvailability", () => {
  it("shows an extra Saturday in the preview, and lists the change", async () => {
    const board = await loadAvailability(SCOPE, NOW);
    if (board === "migration-pending") throw new Error("expected a board");

    expect(board.preview.find((day) => day.date === "2027-03-06")!.windows).toEqual([{ start: "09:00", end: "11:00" }]);
    // The Tuesday grid still applies on the days no change touches.
    expect(board.preview.find((day) => day.date === "2027-03-02")!.windows).toEqual([{ start: "16:00", end: "18:00" }]);
    expect(board.changes).toEqual([expect.objectContaining({ id: "chg-1", date: "2027-03-06", kind: "open" })]);
  });

  it("keeps the page when the change table is missing, and says the feature is off", async () => {
    db.tutorAvailabilityException.findMany.mockRejectedValue(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );

    const board = await loadAvailability(SCOPE, NOW);
    if (board === "migration-pending") throw new Error("the grid works without this table");

    expect(board.changes).toBeNull();
    expect(board.preview.find((day) => day.date === "2027-03-02")!.windows).toHaveLength(1);
  });
});

describe("saveAvailabilityExceptionAction", () => {
  it("writes the change against the signed-in tutor, the date as a calendar date", async () => {
    const result = await saveAvailabilityExceptionAction(change());

    expect(result).toMatchObject({ ok: true });
    expect(db.tutorAvailabilityException.create.mock.calls[0]![0].data).toEqual({
      tutorId: "tutor-row-1",
      date: new Date("2099-03-06T00:00:00.000Z"),
      kind: "open",
      startTime: "09:00",
      endTime: "11:00",
      timezone: ZONE,
      note: null,
    });
    expect(db.auditLog.create.mock.calls[0]![0].data).toMatchObject({ actorId: "user-1", entityId: "chg-9" });
  });

  it("saves a whole closed day with no times at all", async () => {
    const result = await saveAvailabilityExceptionAction(change({ kind: "closed", startTime: "", endTime: "" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.tutorAvailabilityException.create.mock.calls[0]![0].data).toMatchObject({ startTime: null, endTime: null });
  });

  it.each([
    [{ startTime: "", endTime: "" }, "needs a start and an end time"],
    [{ kind: "closed", endTime: "" }, "or neither"],
    [{ startTime: "9:00" }, "HH:MM"],
    [{ startTime: "11:00", endTime: "09:00" }, "after the start time"],
    [{ date: "2020-01-04" }, "has passed"],
  ])("refuses %o in words before it reaches the table", async (over, words) => {
    const result = await saveAvailabilityExceptionAction(change(over));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(words);
    expect(db.tutorAvailabilityException.create).not.toHaveBeenCalled();
  });
});

describe("removeAvailabilityExceptionAction", () => {
  it("removes only a change belonging to the signed-in tutor", async () => {
    const result = await removeAvailabilityExceptionAction(form({ changeId: "chg-1" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.tutorAvailabilityException.deleteMany).toHaveBeenCalledWith({ where: { id: "chg-1", tutorId: "tutor-row-1" } });
  });

  it("reads another tutor's change as gone", async () => {
    db.tutorAvailabilityException.deleteMany.mockResolvedValue({ count: 0 });

    const result = await removeAvailabilityExceptionAction(form({ changeId: "someone-elses" }));

    expect(result).toEqual({ ok: false, error: "That change is not on your calendar any more." });
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});

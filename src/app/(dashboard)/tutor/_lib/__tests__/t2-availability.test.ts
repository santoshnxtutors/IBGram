import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The availability check behind `sendProposalAction`.
 *
 * A proposal's slots are the only times the family can pick from, so a slot
 * the tutor does not actually work becomes a confirmed class that is then
 * cancelled — and the tutor pays for that twice, once in the lost class and
 * once in the reliability measure. The check therefore has to agree with the
 * tutor's own timetable screen, and that screen cuts closures out of the grid.
 *
 * The cases here are the ones where "it looked available" and "it was
 * available" came apart:
 *
 *   1. **A day inside the grid but inside the tutor's own leave is refused.**
 *      The input to `coveredByAvailability` used to carry the grid and no
 *      holidays, which is not "ignore holidays" — `windowsOn` subtracts an
 *      empty cut list, so a closed day arrived as fully open.
 *   2. **The refusal names the closure.** "Widen the grid" sends the tutor to
 *      edit hours that were never the problem.
 *   3. **A platform closure refuses it as well**, and says so: the tutor
 *      cannot lift that one, so a sentence implying they can is worse than no
 *      sentence.
 *   4. **A half-day closure cuts only its hours.** Recorded leave for a
 *      morning must leave the afternoon bookable, or an operator ends up
 *      chasing a clash against a lesson that is going ahead fine.
 *   5. **A clear slot still sends.** A guard that refuses everything passes
 *      every test about refusing.
 *   6. **An environment without the tables still sends.** No `TeachingHoliday`
 *      means no closures and no `TutorAvailabilityException` means no one-day
 *      changes, which are answers, not faults — and the predicate has to be the
 *      Prisma CODE, never the message text.
 *   7. **A one-day change is read.** Both callers of `coveredByAvailability`
 *      once built the input without `exceptions`, so a Saturday the tutor
 *      opened was refused and an afternoon they blocked was offered.
 *   8. **A refusal caused by a one-day change names that day.** "Widen the
 *      grid" changes nothing on a date whose grid the change replaces.
 */

const db = {
  tutorAvailability: { findMany: vi.fn() },
  teachingHoliday: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
};

const h = {
  tutorContext: vi.fn(),
  myProposals: vi.fn(),
  requestInMyFeed: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ toString: () => "" })) }));
vi.mock("../t2-data", () => ({
  tutorContext: h.tutorContext,
  myProposals: h.myProposals,
  requestInMyFeed: h.requestInMyFeed,
}));

const { sendProposalAction } = await import("../t2-actions");

const TUTOR_ID = "tutor-1";
const ZONE = "Asia/Kolkata";

/** Tuesdays, far enough out that the real clock cannot make one flake. */
const TUE_16_00 = new Date("2027-03-02T10:30:00.000Z");
const TUE_10_00 = new Date("2027-03-02T04:30:00.000Z");
const NEXT_TUE_16_00 = new Date("2027-03-09T10:30:00.000Z");

/** Tuesday 09:00-18:00 IST, so both slots above sit inside the grid. */
const GRID = [
  {
    dayOfWeek: 2,
    startTime: "09:00",
    endTime: "18:00",
    timezone: ZONE,
    isActive: true,
    effectiveFrom: null,
    effectiveTo: null,
  },
];

function holiday(over: Record<string, unknown> = {}) {
  return {
    id: "hol-1",
    scope: "tutor",
    tutorId: TUTOR_ID,
    name: "Family wedding",
    startDate: "2027-03-02",
    endDate: "2027-03-02",
    timezone: ZONE,
    startTime: null,
    endTime: null,
    isActive: true,
    ...over,
  };
}

/** Long enough for `MIN_PITCH_CHARS`, which is the rule checked before this one. */
const PITCH =
  "I teach IB HL Physics by working backwards from the paper, so we spend the first few weeks on the mark scheme itself.";

function form(slots: Date[]) {
  const data = new FormData();
  data.append("requestId", "req-1");
  data.append("pitch", PITCH);
  data.append("rate", "1500.00");
  for (const slot of slots) data.append("slot", slot.toISOString());
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorContext.mockResolvedValue({ tutorId: TUTOR_ID, userId: "user-1", verified: true });
  h.myProposals.mockResolvedValue({ state: "ready", proposals: [], rows: [] });
  db.tutorAvailability.findMany.mockResolvedValue(GRID);
  db.teachingHoliday.findMany.mockResolvedValue([]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([]);
  // The request is open and in this tutor's feed; then the INSERT.
  h.requestInMyFeed.mockResolvedValue({
    state: "ready",
    verdict: { requests: [{ id: "req-1" }], blockedBy: null, emptyReason: null },
  });
  db.$executeRaw.mockResolvedValue(1);
});

describe("sendProposalAction, against the feed's own gate", () => {
  it("refuses a paused profile with the feed's reason, and writes nothing", async () => {
    h.requestInMyFeed.mockResolvedValue({
      state: "ready",
      verdict: { requests: [], blockedBy: "paused", emptyReason: "Your profile is paused." },
    });

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result).toEqual({ ok: false, error: "Your profile is paused." });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("refuses an open request the matcher does not give this tutor", async () => {
    h.requestInMyFeed.mockResolvedValue({
      state: "ready",
      verdict: { requests: [], blockedBy: null, emptyReason: "No open requests match." },
    });

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(false);
    expect(h.requestInMyFeed).toHaveBeenCalledWith(expect.objectContaining({ tutorId: TUTOR_ID }), "req-1");
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
});

describe("sendProposalAction, against the tutor's closures", () => {
  it("refuses a slot inside the tutor's own leave, and names it", async () => {
    db.teachingHoliday.findMany.mockResolvedValue([holiday()]);

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(false);
    // The whole-day closure covers the 2nd; the 9th is clear, so the first
    // offered slot is the one reported.
    expect(!result.ok && result.error).toContain("Family wedding");
    // Naming the wrong fix is the part that costs the tutor time.
    expect(!result.ok && result.error).not.toContain("widen the grid");
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("asks for this tutor's leave AND every platform closure, live rows only", async () => {
    await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    const { where } = db.teachingHoliday.findMany.mock.calls[0]![0];
    expect(where.isActive).toBe(true);
    expect(where.OR).toEqual([{ scope: "tutor", tutorId: TUTOR_ID }, { scope: "platform" }]);
    // Bounded a day before the earliest slot: the slack covers `endDate` being
    // a date in the holiday's own zone rather than this tutor's.
    expect(where.endDate).toEqual({ gte: "2027-03-01" });
  });

  it("refuses a slot inside a platform closure, which the tutor cannot lift", async () => {
    db.teachingHoliday.findMany.mockResolvedValue([
      holiday({ id: "hol-2", scope: "platform", tutorId: null, name: "Republic Day" }),
    ]);

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("Republic Day");
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("lets an afternoon through when the leave is only the morning", async () => {
    // 09:00-12:00 IST on the 2nd. The 16:00 slot is after it.
    db.teachingHoliday.findMany.mockResolvedValue([
      holiday({ name: "School run", startTime: "09:00", endTime: "12:00" }),
    ]);

    const clear = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));
    expect(clear.ok).toBe(true);

    // ...and the morning slot inside those hours is still refused, so the pass
    // above is the half-day working rather than the cut being dropped.
    db.$executeRaw.mockClear();
    const blocked = await sendProposalAction(form([TUE_10_00, NEXT_TUE_16_00]));
    expect(blocked.ok).toBe(false);
    expect(!blocked.ok && blocked.error).toContain("School run");
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("sends when nothing is in the way", async () => {
    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(true);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("sends on an environment where neither closure table has been migrated", async () => {
    // Matched by code, never by message: a driver version away, the text
    // would turn a handled case into an outage.
    const missing = () => Object.assign(new Error("relation does not exist"), { code: "P2021" });
    db.teachingHoliday.findMany.mockRejectedValue(missing());
    db.tutorAvailabilityException.findMany.mockRejectedValue(missing());

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(true);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("lets a slot through on a day the tutor opened with a one-day change", async () => {
    // Saturday 10:00 IST. The grid has no Saturday at all.
    const SAT_10_00 = new Date("2027-03-06T04:30:00.000Z");
    db.tutorAvailabilityException.findMany.mockResolvedValue([
      {
        id: "chg-1",
        date: new Date("2027-03-06T00:00:00.000Z"),
        kind: "open",
        startTime: "09:00",
        endTime: "12:00",
        timezone: ZONE,
        note: null,
      },
    ]);

    const result = await sendProposalAction(form([SAT_10_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(true);
    // This tutor's changes only, around the offered dates.
    expect(db.tutorAvailabilityException.findMany.mock.calls[0]![0].where.tutorId).toBe(TUTOR_ID);
  });

  it("refuses a slot inside hours a one-day change blocked, and points at that day", async () => {
    db.tutorAvailabilityException.findMany.mockResolvedValue([
      {
        id: "chg-2",
        date: new Date("2027-03-02T00:00:00.000Z"),
        kind: "closed",
        startTime: "15:00",
        endTime: "18:00",
        timezone: ZONE,
        note: "Dentist",
      },
    ]);

    const result = await sendProposalAction(form([TUE_16_00, NEXT_TUE_16_00]));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("2027-03-02");
    expect(!result.ok && result.error).not.toContain("widen the grid");
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("still refuses a time outside the grid, with the grid's own sentence", async () => {
    // 10:30 UTC on a Wednesday — inside no slot at all.
    const result = await sendProposalAction(
      form([new Date("2027-03-03T10:30:00.000Z"), NEXT_TUE_16_00]),
    );

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("widen the grid");
  });
});

describe("sendProposalAction, the rate and the error it shows", () => {
  const withRate = (rate: string) => {
    const data = form([TUE_16_00, NEXT_TUE_16_00]);
    data.set("rate", rate);
    return data;
  };

  it.each(["-500", "0", "abc", "1e5", "2500.555", "999999.99"])("refuses %s before any SQL runs", async (rate) => {
    const result = await sendProposalAction(withRate(rate));

    expect(result.ok).toBe(false);
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("never hands the tutor a raw database error", async () => {
    db.$executeRaw.mockRejectedValue(
      new Error('Invalid `prisma.$executeRaw()` invocation: Raw query failed. Code: `22003`. Message: `numeric field overflow` on "TutorProposal"'),
    );
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await sendProposalAction(withRate("1500"));

    expect(result).toEqual({ ok: false, error: "Something went wrong and nothing was saved. Try again in a minute." });
    quiet.mockRestore();
  });
});

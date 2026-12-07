import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Putting a staff observer into a room — the one write that makes an invisible
 * watch possible.
 *
 * `addStudioObserver` is the only thing in the product that writes a
 * `role: "staff"` participant row, and for the whole of Phase 11 it had no
 * caller: every piece of machinery downstream of it was built and unreachable.
 * Now that `/admin/studio` calls it, these are the properties the console
 * depends on and that no pure test above it can see:
 *
 *   1. **No phantom observers.** The row has to exist BEFORE the join, because
 *      `decideJoin` reads it to decide — so this function is the only place
 *      that can refuse one. The admin wall counts `invisible` ROWS rather than
 *      arrivals, so a row written for a room nobody could enter says
 *      "1 observer(s) watching" beside a family's lesson for ever.
 *
 *   2. **The redirect target comes from the row, not from the caller.**
 *      `/studio` is keyed by `sessionId` and this is keyed by `roomId`. A
 *      caller allowed to pass both could put an observer in room A and send
 *      them into session B.
 *
 *   3. **A missing `User` row is a sentence, not a 500.** The console's
 *      cutover owner signs in with an `env:` identity and no `User` record, so
 *      the foreign key genuinely fails for a real person pressing a real
 *      button.
 *
 *   4. **A second watch does not touch the first row.** `joinedAt`, `leftAt`
 *      and `rejoinCount` are that observer's attendance record.
 *
 *   5. **A seat the room has seen is never hidden again.** Property 4 means a
 *      watch cannot change an existing row, so a watch over a visible seat has
 *      to be refused: answering `ok` sends the operator in visibly, under an
 *      audit entry that says they went in invisibly.
 */

const OPEN_ROOM = {
  sessionId: "sess-1",
  status: "live" as string,
  // Doors open 09:50 and close 11:15 — scheduled + duration + the 15-minute
  // grace period. Every clock case below is placed against those two.
  session: { scheduledAt: new Date("2026-03-02T10:00:00.000Z"), durationMinutes: 60 },
};

const DURING = new Date("2026-03-02T10:30:00.000Z");

const db = {
  room: null as typeof OPEN_ROOM | null,
  created: [] as Array<Record<string, unknown>>,
  createArgs: null as Record<string, unknown> | null,
  findError: null as unknown,
  createError: null as unknown,
};

/** Stands in for both a Prisma client and an open transaction — same shape. */
const client = {
  studioRoom: {
    findUnique: vi.fn(async () => {
      if (db.findError) throw db.findError;
      return db.room;
    }),
  },
  studioParticipant: {
    createMany: vi.fn(
      async (args: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
        if (db.createError) throw db.createError;
        db.createArgs = args as Record<string, unknown>;
        // `skipDuplicates` on the (roomId, userId) unique key, as Postgres does
        // it: the row already there wins, untouched. Property 5 is about that
        // row, so a fake that appended a second one would hide the bug.
        const fresh = args.data.filter(
          (row) =>
            !args.skipDuplicates ||
            !db.created.some((seat) => seat.roomId === row.roomId && seat.userId === row.userId),
        );
        db.created.push(...fresh);
        return { count: fresh.length };
      },
    ),
    count: vi.fn(
      async (args: { where: Record<string, unknown> }) =>
        db.created.filter((seat) =>
          Object.entries(args.where).every(([field, value]) => seat[field] === value),
        ).length,
    ),
  },
};

vi.mock("@/lib/db", () => ({ prisma: client }));

const { addStudioObserver } = await import("../provision");

/** A Prisma error as the client reports it: a code, never a message. */
function prismaError(code: string) {
  return Object.assign(new Error(`ignored — ${code}`), { code });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.room = { ...OPEN_ROOM, session: { ...OPEN_ROOM.session } };
  db.created = [];
  db.createArgs = null;
  db.findError = null;
  db.createError = null;
});

describe("a watch that lands", () => {
  it("writes one invisible staff row and answers with the class, not the room", async () => {
    const result = await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING });

    // Property 2: the caller redirects to this, and it was read off the row.
    expect(result).toEqual({ ok: true, sessionId: "sess-1" });
    expect(db.created).toEqual([
      { roomId: "room-1", userId: "staff-user", role: "staff", invisible: true },
    ]);
  });

  it("skips duplicates rather than updating, so a second press keeps the first arrival", async () => {
    /**
     * Property 4. An `upsert` here would look identical in every other test
     * and would reset `joinedAt` every time somebody pressed Watch again,
     * which is the same class of bug `ensureStudioRoom` avoids for the tutor
     * and student.
     */
    await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING });
    expect(db.createArgs).toMatchObject({ skipDuplicates: true });
  });

  it("honours a visible observer, because that is a different act", async () => {
    // An operator who joins visibly changes the lesson: the tutor sees them
    // arrive. Nothing here decides which it is, so the flag has to travel.
    await addStudioObserver("room-1", "staff-user", { invisible: false, now: DURING });
    expect(db.created[0]).toMatchObject({ invisible: false });
  });

  it("writes through the client it was given, so a caller can put it in a transaction", async () => {
    /**
     * `/admin/studio` hands this the `mutate()` transaction, so that a grant
     * whose audit entry fails to write is a grant that never happened. If the
     * parameter were ignored and the global client used instead, that
     * guarantee would be silently gone and every other test here would still
     * pass.
     */
    const tx = {
      studioRoom: { findUnique: vi.fn(async () => db.room) },
      studioParticipant: {
        createMany: vi.fn(async () => ({ count: 1 })),
        count: vi.fn(async () => 0),
      },
    };

    await addStudioObserver(
      "room-1",
      "staff-user",
      { invisible: true, now: DURING },
      tx as never,
    );

    expect(tx.studioParticipant.createMany).toHaveBeenCalledTimes(1);
    expect(client.studioParticipant.createMany).not.toHaveBeenCalled();
  });
});

describe("a watch that cannot land writes nothing", () => {
  /** Property 1 — every case in this block must leave the room untouched. */
  const wroteNothing = () => expect(db.created).toEqual([]);

  it("refuses a room that is not there", async () => {
    db.room = null;
    expect(await addStudioObserver("gone", "staff-user", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "no-room",
    });
    wroteNothing();
  });

  it("refuses a class the tutor has ended", async () => {
    // `decideJoin` refuses `room-ended` before it looks at the clock, so a row
    // written here could never be used by anybody.
    db.room = { ...OPEN_ROOM, status: "ended" };
    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "closed",
    });
    wroteNothing();
  });

  it("refuses before the doors open", async () => {
    /**
     * The wall looks an hour forward and the doors open ten minutes before the
     * class, so most upcoming rows are in this state. Without the refusal,
     * glancing at a class due in forty minutes would permanently add an
     * observer to it.
     */
    const elevenMinutesEarly = new Date("2026-03-02T09:49:00.000Z");
    expect(
      await addStudioObserver("room-1", "staff-user", { invisible: true, now: elevenMinutesEarly }),
    ).toEqual({ ok: false, reason: "closed" });
    wroteNothing();
  });

  it("refuses after the grace period, which is where most of the wall sits", async () => {
    // The wall looks three HOURS back; the room stops accepting joins fifteen
    // minutes after it should have ended. Every row older than that is here.
    const afterGrace = new Date("2026-03-02T11:16:00.000Z");
    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: afterGrace })).toEqual({
      ok: false,
      reason: "closed",
    });
    wroteNothing();
  });

  it("allows the exact instant the doors open, because the window is inclusive", async () => {
    /**
     * The boundary, asserted because the two refusals above are the kind of
     * check that gets written with the comparison the wrong way round — and a
     * tutor setting up a board at T−10 is the ordinary case, not an edge one.
     */
    const doorsOpen = new Date("2026-03-02T09:50:00.000Z");
    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: doorsOpen })).toEqual({
      ok: true,
      sessionId: "sess-1",
    });
  });

  it("says so when the observer has no user account, instead of throwing", async () => {
    /**
     * Property 3, and matched by CODE: P2003 is the foreign key, and the room
     * has already been read by the time the write runs, so the user's is the
     * only key left to fail. The operator gets a sentence naming what is
     * missing; a 500 would read as the classroom being broken.
     */
    db.createError = prismaError("P2003");
    expect(await addStudioObserver("room-1", "env:owner", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "no-user",
    });
  });

  it("says so when the Studio tables are not migrated, on either statement", async () => {
    // The admin wall already degrades to "the migration has not run"; the
    // button on it must not 500 where the page says that politely.
    db.findError = prismaError("P2021");
    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "not-migrated",
    });

    db.findError = null;
    db.createError = prismaError("P2021");
    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "not-migrated",
    });
  });

  it("lets a real database fault through rather than dressing it up as a refusal", async () => {
    /**
     * A dropped connection is not "the room is closed". Swallowing it would
     * tell an operator the lesson could not be watched for a reason that is
     * not true, and would hide an outage from whoever is on call.
     */
    db.findError = prismaError("P1001");
    await expect(
      addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING }),
    ).rejects.toThrow();
  });
});

describe("a seat the room has seen is never hidden again", () => {
  it("refuses an invisible watch from somebody who joined visibly, and leaves their seat as it is", async () => {
    /**
     * Property 5, in the order it happens on the wall: "Join visibly…" first,
     * "Watch invisibly" later. `skipDuplicates` keeps the visible row, so
     * without the refusal this answered `ok` and the console sent the
     * operator into the class seen and able to speak, under an audit entry
     * recording an invisible watch.
     */
    await addStudioObserver("room-1", "staff-user", { invisible: false, now: DURING });

    expect(await addStudioObserver("room-1", "staff-user", { invisible: true, now: DURING })).toEqual({
      ok: false,
      reason: "already-visible",
    });
    // Refused, not mended by hiding them: the room has seen this person, so
    // the seat stays the one seat it was, and visible.
    expect(db.created).toEqual([
      { roomId: "room-1", userId: "staff-user", role: "staff", invisible: false },
    ]);
  });

  it("refuses nothing else: going back to a seat you already hold still lands", async () => {
    /**
     * A watcher pressing Watch again and a visible operator pressing Join
     * again are both going back to their own seat. A check written as "has a
     * seat" instead of "has a VISIBLE seat", or applied to visible requests
     * too, would lock each of them out of a lesson they are already part of.
     */
    await addStudioObserver("room-1", "watcher", { invisible: true, now: DURING });
    expect(await addStudioObserver("room-1", "watcher", { invisible: true, now: DURING })).toEqual({
      ok: true,
      sessionId: "sess-1",
    });

    await addStudioObserver("room-1", "joiner", { invisible: false, now: DURING });
    expect(await addStudioObserver("room-1", "joiner", { invisible: false, now: DURING })).toEqual({
      ok: true,
      sessionId: "sess-1",
    });
  });
});

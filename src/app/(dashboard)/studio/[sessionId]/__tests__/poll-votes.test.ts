import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A vote in the room's record. One person has one answer to one poll, and
 * changing their mind changes it: a row per press would let one seat fill the
 * table by tapping.
 */

type Row = { id: string; roomId: string; actorUserId: string; kind: string; payload: Record<string, unknown>; at: number };

const db = vi.hoisted(() => ({
  seat: { userId: "stu-1", role: "student", invisible: false },
  events: [] as Row[],
  writes: 0,
  failure: null as Error | null,
}));

vi.mock("@/lib/studio/seat", () => ({ participantOf: vi.fn(async () => db.seat) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioEvent: {
      create: vi.fn(async ({ data }: { data: Omit<Row, "id" | "at"> }) => {
        if (db.failure) throw db.failure;
        db.events.push({ id: `cuid-${db.events.length}`, at: ++db.writes, ...data });
      }),
      upsert: vi.fn(
        async ({ where, create, update }: { where: { id: string }; create: Omit<Row, "at">; update: Partial<Omit<Row, "at">> & { at?: Date } }) => {
          if (db.failure) throw db.failure;
          const row = db.events.find((kept) => kept.id === where.id);
          if (!row) db.events.push({ at: ++db.writes, ...create });
          // The room's timeline is read by time, so a changed answer moves with it.
          else if (update.at instanceof Date) Object.assign(row, update, { at: ++db.writes });
        },
      ),
    },
  },
}));

const { votePollAction } = await import("../poll-actions");

const vote = (voter: string, choice: number, pollId = "poll-1") => {
  db.seat = { userId: voter, role: "student", invisible: false };
  return votePollAction({ roomId: "room-1", pollId, shape: "abcd", choice });
};
const answers = () => db.events.map((row) => [row.actorUserId, row.payload.pollId, row.payload.choice]);

beforeEach(() => {
  db.seat = { userId: "stu-1", role: "student", invisible: false };
  db.events = [];
  db.writes = 0;
  db.failure = null;
});

describe("a recorded vote", () => {
  it("is one row per person, holding the answer they settled on", async () => {
    for (const choice of [1, 1, 3, 2]) await vote("stu-1", choice);
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({
      roomId: "room-1",
      actorUserId: "stu-1",
      kind: "poll.vote",
      payload: { pollId: "poll-1", choice: 2, role: "student" },
      at: 4,
    });
  });

  it("is kept apart for every voter and every poll", async () => {
    await vote("stu-1", 0);
    await vote("stu-2", 1);
    await vote("stu-1", 2, "poll-2");
    expect(answers()).toEqual([
      ["stu-1", "poll-1", 0],
      ["stu-2", "poll-1", 1],
      ["stu-1", "poll-2", 2],
    ]);
  });

  // The poll id comes from the browser and is part of the row's key.
  it("cannot be changed by somebody else, whatever poll id they send", async () => {
    await vote("stu-2", 1);
    for (const crafted of ["poll-1", "poll-1:stu-2", "stu-2:poll-1", ":stu-2:poll-1", "poll.vote:room-1:stu-2:poll-1"]) {
      await vote("stu-1", 3, crafted);
    }
    expect(answers().filter(([voter]) => voter === "stu-2")).toEqual([["stu-2", "poll-1", 1]]);
  });

  it("is not taken from somebody watching unseen", async () => {
    db.seat = { userId: "staff-1", role: "staff", invisible: true };
    await votePollAction({ roomId: "room-1", pollId: "poll-1", shape: "abcd", choice: 1 });
    expect(db.events).toEqual([]);
  });

  it("is a student's: a parent sitting in, or the tutor, answers nothing", async () => {
    for (const role of ["parent", "tutor"]) {
      db.seat = { userId: `${role}-1`, role, invisible: false };
      await votePollAction({ roomId: "room-1", pollId: "poll-1", shape: "abcd", choice: 1 });
    }
    expect(db.events).toEqual([]);
  });

  it("is lost quietly, not thrown into the lesson, before the Studio tables exist", async () => {
    db.failure = Object.assign(new Error("missing"), { code: "P2021" });
    await expect(vote("stu-1", 1)).resolves.toBeUndefined();
  });
});

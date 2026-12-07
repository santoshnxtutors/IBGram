import { beforeEach, describe, expect, it, vi } from "vitest";

type EventRow = { id: string; roomId: string; kind: string; payload: unknown; at: Date };
type EventRead = {
  where: { kind: string | { in: string[] } };
  orderBy: { at: "asc" | "desc" };
  select: Partial<Record<keyof EventRow, boolean>>;
  take: number;
};

const db = {
  events: [] as EventRow[],
  /** Every `studioEvent.findMany` argument, so what was asked for can be inspected. */
  reads: [] as EventRead[],
};

/**
 * One class's room, and an event table that honours what it is asked for: the
 * kind, the order, the ceiling and the columns. A read that asks for the wrong
 * rows gets the wrong rows, as it would from Postgres.
 */
vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findUnique: async () => ({ id: "room-1" }),
      findMany: async () => [{ id: "room-1", sessionId: "ts-1" }],
    },
    studioEvent: {
      findMany: async (args: EventRead) => {
        db.reads.push(args);
        const kinds = typeof args.where.kind === "string" ? [args.where.kind] : args.where.kind.in;
        const direction = args.orderBy.at === "asc" ? 1 : -1;
        return db.events
          .filter((row) => kinds.includes(row.kind))
          .sort((a, b) => direction * (a.at.getTime() - b.at.getTime()))
          .slice(0, args.take)
          .map((row) => Object.fromEntries(Object.keys(args.select).map((key) => [key, row[key as keyof EventRow]])));
      },
    },
  },
}));

const { doubtsForSession, homeworkFrom, mergeHomework } = await import("../doubts");

beforeEach(() => {
  db.events = [];
  db.reads = [];
});

/**
 * The loop from confusion to practice.
 *
 * §5.7.7 wants a pinned doubt to land in the student's homework "instead of in
 * a WhatsApp message". The database half is `doubtsForSession`, at the bottom;
 * above it are the two pure pieces, and both have a failure mode that reaches a
 * family.
 *
 * `mergeHomework` is the one that matters. It runs against a column the tutor
 * is actively typing into, and the two ways to get it wrong are both bad in
 * front of a parent: wiping what the tutor wrote, or listing the same question
 * twice because they pressed the button again.
 */

const doubt = (id: string, text: string): Parameters<typeof homeworkFrom>[0][number] => ({
  id,
  text,
  at: new Date("2026-11-14T10:00:00.000Z"),
  boardSnapshotId: null,
});

describe("homeworkFrom", () => {
  it("is empty for no doubts, so nothing is appended", () => {
    expect(homeworkFrom([])).toBe("");
  });

  it("uses the student's own words", () => {
    // Rewriting them would turn "I didn't get why the sign flips" into a
    // teacher's phrasing, and the point is that the student recognises it.
    const text = homeworkFrom([doubt("d1", "why does the sign flip?")]);
    expect(text).toContain("why does the sign flip?");
  });

  it("says 'doubt' for one and 'doubts' for several", () => {
    expect(homeworkFrom([doubt("d1", "a")])).toMatch(/the doubt you pinned/);
    expect(homeworkFrom([doubt("d1", "a"), doubt("d2", "b")])).toMatch(/the doubts you pinned/);
  });

  it("puts each doubt on its own bulleted line", () => {
    const text = homeworkFrom([doubt("d1", "first"), doubt("d2", "second")]);
    expect(text.split("\n").filter((line) => line.startsWith("•"))).toHaveLength(2);
  });
});

describe("mergeHomework", () => {
  it("never destroys what the tutor already wrote", () => {
    /**
     * The worst outcome here. The tutor types their write-up, presses the
     * button, and their paragraph vanishes — in the field the family reads.
     */
    const existing = "Finish exercise 4B, questions 1 to 10.";
    const merged = mergeHomework(existing, homeworkFrom([doubt("d1", "why the sign flips")]));

    expect(merged).toContain(existing);
    expect(merged).toContain("why the sign flips");
  });

  it("uses the addition when there was nothing there", () => {
    const addition = homeworkFrom([doubt("d1", "a")]);
    expect(mergeHomework(null, addition)).toBe(addition);
    expect(mergeHomework("   ", addition)).toBe(addition);
  });

  it("does not list the same doubt twice", () => {
    // A tutor who presses the button, keeps typing, and presses it again.
    const addition = homeworkFrom([doubt("d1", "why the sign flips")]);
    const once = mergeHomework("", addition);
    const twice = mergeHomework(once, addition);

    expect(twice.match(/why the sign flips/g)).toHaveLength(1);
  });

  it("adds only the doubts that are new", () => {
    const first = mergeHomework("", homeworkFrom([doubt("d1", "alpha")]));
    const second = mergeHomework(first, homeworkFrom([doubt("d1", "alpha"), doubt("d2", "beta")]));

    expect(second.match(/alpha/g)).toHaveLength(1);
    expect(second).toContain("beta");
  });

  it("matches whole lines, not substrings", () => {
    /**
     * "• solve for x" must not suppress "• solve for x and y". A substring
     * check would silently drop the second, harder question — the one more
     * likely to be the real gap.
     */
    const existing = mergeHomework("", homeworkFrom([doubt("d1", "solve for x")]));
    const merged = mergeHomework(existing, homeworkFrom([doubt("d2", "solve for x and y")]));

    expect(merged).toContain("• solve for x and y");
    expect(merged.split("\n").filter((line) => line.trim() === "• solve for x")).toHaveLength(1);
  });

  it("returns what was there when the addition is empty", () => {
    expect(mergeHomework("Exercise 4B", "")).toBe("Exercise 4B");
    expect(mergeHomework("Exercise 4B", homeworkFrom([]))).toBe("Exercise 4B");
  });
});

describe("doubtsForSession", () => {
  /**
   * The reader behind the recap the parent reads and the class record. Tutor
   * and student each save the board every thirty seconds, so the snapshots
   * outnumber the doubts by hundreds to one in a long lesson.
   */
  const START = Date.parse("2026-11-14T10:00:00.000Z");
  const event = (id: string, kind: string, second: number, payload: unknown): EventRow => ({
    id,
    roomId: "room-1",
    kind,
    payload,
    at: new Date(START + second * 1000),
  });
  const board = (id: string, second: number) =>
    event(id, "board.snapshot", second, { count: 1, elements: [{ id: "el-1" }] });
  const pin = (id: string, text: string, second: number) => event(id, "doubt.pin", second, { text });

  it("still finds a doubt pinned at the end of a long lesson", async () => {
    // 600 saves from two people drawing is two and a half hours. One
    // oldest-first read of 500 rows shared by both kinds filled up with boards,
    // and the late question never reached the family.
    db.events = Array.from({ length: 600 }, (_, i) => board(`snap-${i}`, i * 15));
    db.events.push(pin("late", "why does the area come out negative?", 600 * 15));

    const doubts = await doubtsForSession("ts-1");

    expect(doubts.map((doubt) => doubt.text)).toEqual(["why does the area come out negative?"]);
    // On the last board saved before it was pinned.
    expect(doubts[0]?.boardSnapshotId).toBe("snap-599");
  });

  it("places a doubt on its board without loading any board's drawing", async () => {
    // A snapshot's payload is the whole scene. Only its id and time decide
    // which board a doubt sits on, and the class record runs this on every view.
    db.events = [board("snap-1", 0), pin("d1", "lost me at the substitution", 10)];

    const doubts = await doubtsForSession("ts-1");

    expect(doubts[0]?.boardSnapshotId).toBe("snap-1");
    const boardReads = db.reads.filter(({ where }) =>
      (typeof where.kind === "string" ? [where.kind] : where.kind.in).includes("board.snapshot"),
    );
    expect(boardReads.length).toBeGreaterThan(0);
    for (const read of boardReads) expect(read.select).not.toHaveProperty("payload");
  });
});

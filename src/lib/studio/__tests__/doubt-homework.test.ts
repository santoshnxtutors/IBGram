import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The far end of §5.7.7's loop: **a pinned doubt reaches the homework list
 * with its snapshot, or the feature does not exist.**
 *
 * `doubts.ts` has always captured the board at the moment of the pin. What it
 * did not do was carry it any further than the tutor's note desk: the
 * acceptance was a line of text, and nothing downstream could tell which
 * homework line had been a doubt. These are the two pieces that close it —
 * recognising the line again (`doubtsInHomework`) and reading the board behind
 * it (`boardSnapshot`).
 *
 * The cases below are the ones with a consequence for a family:
 *
 *   - A board shown under the wrong homework line. Worse than no board: a
 *     student revises from a picture of somebody else's lesson.
 *   - A doubt the tutor deliberately did NOT accept turning up anyway, which
 *     overrides the one judgement this feature leaves to a human.
 *   - Any snapshot reachable by naming its id, which is every board of every
 *     family out of one homework row.
 */

const db = {
  /** What `studioEvent.findFirst` hands back, `where` and all. */
  row: null as Record<string, unknown> | null,
  /** The failure the query raises instead of returning, if any. */
  fail: null as { code: string } | null,
  /** Every `where` the module sent, so the scoping can be inspected. */
  queries: [] as Array<Record<string, unknown>>,
};

vi.mock("@/lib/db", () => ({
  prisma: {
    studioEvent: {
      findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => {
        db.queries.push(args.where);
        if (db.fail) throw db.fail;
        return db.row;
      }),
    },
  },
}));

const { boardSnapshot, doubtLine, doubtsInHomework, homeworkFrom, mergeHomework } = await import(
  "../doubts"
);

const AT = new Date("2026-11-14T10:00:00.000Z");

const doubt = (id: string, text: string, boardSnapshotId: string | null = null) => ({
  id,
  text,
  at: AT,
  boardSnapshotId,
});

beforeEach(() => {
  db.row = null;
  db.fail = null;
  db.queries = [];
});

describe("doubtsInHomework", () => {
  it("carries the snapshot through the write the tutor actually performs", () => {
    /**
     * The named test from both plans, run end to end over the real writer: the
     * tutor's button inserts `homeworkFrom`, the save merges it into whatever
     * they had typed, and weeks later the student's loader has to find the
     * doubt — and its board — in that column.
     */
    const pinned = doubt("d1", "I did not follow the substitution step", "snap-7");
    const stored = mergeHomework("Finish exercise 4B.", homeworkFrom([pinned]));

    const found = doubtsInHomework(stored, [pinned]);

    expect(found).toHaveLength(1);
    expect(found[0].id).toBe("d1");
    expect(found[0].boardSnapshotId).toBe("snap-7");
    // The line is returned too, so a renderer can put the board beside the
    // right line without a third copy of the bullet format.
    expect(stored.split("\n")).toContain(found[0].line);
  });

  it("leaves out a doubt the tutor did not accept", () => {
    // The whole design is "a proposal with evidence, never a verdict". A
    // doubt that appears in the homework list anyway has overruled the one
    // decision this feature leaves to a person.
    const accepted = doubt("d1", "why the sign flips", "snap-1");
    const ignored = doubt("d2", "what is an integral", "snap-2");
    const stored = mergeHomework("", homeworkFrom([accepted]));

    expect(doubtsInHomework(stored, [accepted, ignored]).map((row) => row.id)).toEqual(["d1"]);
  });

  it("attaches no board once the tutor has rewritten the line", () => {
    // Guessing here is the expensive failure: the board under a rewritten line
    // is a picture of a lesson the sentence may no longer be about.
    const pinned = doubt("d1", "why the sign flips", "snap-1");
    const edited = "• Revise the sign rule, then redo Q7";

    expect(doubtsInHomework(edited, [pinned])).toEqual([]);
  });

  it("matches whole lines, not substrings", () => {
    /**
     * `mergeHomework` dedupes on whole lines for this reason and the two rules
     * have to agree. "• solve for x" inside "• solve for x and y" is a
     * different question with a different board behind it.
     */
    const narrow = doubt("d1", "solve for x", "snap-1");
    const wide = doubt("d2", "solve for x and y", "snap-2");
    const stored = mergeHomework("", homeworkFrom([wide]));

    expect(doubtsInHomework(stored, [narrow, wide]).map((row) => row.id)).toEqual(["d2"]);
  });

  it("returns one entry when two doubts say the same thing", () => {
    // `mergeHomework` wrote the line once, so showing it twice would tell a
    // student they have two pieces of homework when they have one.
    const first = doubt("d1", "why the sign flips", "snap-1");
    const again = doubt("d2", "why the sign flips", "snap-9");
    const stored = mergeHomework("", homeworkFrom([first]));

    const found = doubtsInHomework(stored, [first, again]);
    expect(found).toHaveLength(1);
    // The earlier pin wins, because it is the one whose line was written.
    expect(found[0].boardSnapshotId).toBe("snap-1");
  });

  it("keeps a doubt that has no board, rather than dropping it", () => {
    // No snapshot is a fact about the lesson — nobody had drawn anything yet.
    // Dropping the row would also lose the link between the homework line and
    // the student's own words, which is the part they recognise.
    const pinned = doubt("d1", "I am lost", null);
    const stored = mergeHomework("", homeworkFrom([pinned]));

    expect(doubtsInHomework(stored, [pinned])).toEqual([
      { ...pinned, line: doubtLine(pinned) },
    ]);
  });

  it("is empty for homework that is absent or blank", () => {
    // A note the tutor has not shared arrives here as null. That must read as
    // "unknown", not as an empty homework list with boards hanging off it.
    const pinned = doubt("d1", "why the sign flips", "snap-1");
    expect(doubtsInHomework(null, [pinned])).toEqual([]);
    expect(doubtsInHomework("   ", [pinned])).toEqual([]);
  });
});

describe("boardSnapshot", () => {
  const SNAPSHOT = {
    id: "snap-1",
    kind: "board.snapshot",
    payload: { count: 2, elements: [{ id: "el-1" }, { id: "el-2" }] },
    at: AT,
  };

  it("returns the stored elements for a class the caller named", async () => {
    db.row = SNAPSHOT;

    const still = await boardSnapshot("snap-1", "session-1");

    expect(still?.elements).toHaveLength(2);
    expect(still?.id).toBe("snap-1");
  });

  it("asks the database for the snapshot AND the class it belongs to", async () => {
    db.row = SNAPSHOT;
    await boardSnapshot("snap-1", "session-1");

    // Without the session in the `where`, a homework row becomes a reader for
    // every board in the database: the ids are cuids in page markup.
    expect(db.queries[0]).toMatchObject({
      id: "snap-1",
      kind: "board.snapshot",
      room: { sessionId: "session-1" },
    });
  });

  it("refuses a row of the wrong kind even from a database that ignores the query", async () => {
    /**
     * The hostile case the whisper suite in this folder established: the
     * filter is evidence, not the mechanism. A `where` clause edited in a
     * later refactor must not be the only thing standing between a student and
     * another kind of event — here, a whisper about their own family.
     */
    db.row = { id: "snap-1", kind: "whisper", payload: { elements: [{ id: "el-1" }] }, at: AT };

    expect(await boardSnapshot("snap-1", "session-1")).toBeNull();
  });

  it("leaves out a stored iframe element", async () => {
    // `snapshotBoardAction` stores whatever a client sends, and this is the one
    // reader that hands stored elements to Excalidraw, which would run the
    // iframe's HTML in the homework list and the class record.
    const iframe = {
      id: "x",
      type: "iframe",
      customData: { generationData: { status: "done", html: "<script></script>" } },
    };
    db.row = { ...SNAPSHOT, payload: { elements: [{ id: "el-1" }, iframe] } };

    const still = await boardSnapshot("snap-1", "session-1");

    expect(still?.elements).toEqual([{ id: "el-1" }]);
  });

  it("returns nothing for a payload it does not recognise", async () => {
    // An empty canvas would claim the lesson drew nothing. "No board to show"
    // and "a board with nothing on it" are different sentences to a parent.
    db.row = { id: "snap-1", kind: "board.snapshot", payload: { count: 0 }, at: AT };

    expect(await boardSnapshot("snap-1", "session-1")).toBeNull();
  });

  it("reads as absent on a database without the Studio tables", async () => {
    // P2021, by code. The homework list predates the Studio and must keep
    // rendering on an environment that has never had the Phase 11 migration.
    db.fail = { code: "P2021" };

    expect(await boardSnapshot("snap-1", "session-1")).toBeNull();
  });

  it("does not query at all without both ids", async () => {
    expect(await boardSnapshot("", "session-1")).toBeNull();
    expect(await boardSnapshot("snap-1", "")).toBeNull();
    expect(db.queries).toHaveLength(0);
  });

  it("lets a real database failure through", async () => {
    // A connection error is not an absent board, and a null here would tell a
    // student their lesson has no board when the database is simply down.
    db.fail = { code: "P1001" };

    await expect(boardSnapshot("snap-1", "session-1")).rejects.toMatchObject({ code: "P1001" });
  });
});

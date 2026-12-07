import { describe, expect, it } from "vitest";

import { after, backoff, before, counterpartOf, encode } from "../stream";

/**
 * The three parts of `/api/threads/stream` that are pure enough to test
 * without a database. All three were broken in the same route at once.
 */

describe("counterpartOf", () => {
  const convo = { studentId: "student-1", tutorId: "tutor-1" };

  it("gives the tutor to the student", () => {
    expect(counterpartOf(convo, "student-1")).toBe("tutor-1");
  });

  it("gives the student to the tutor", () => {
    expect(counterpartOf(convo, "tutor-1")).toBe("student-1");
  });

  it("never answers with the viewer's own id", () => {
    // The bug: presence was looked up for `user.id`, and the same tick had
    // just stamped that key, so every viewer saw themselves reported as the
    // other party — online, for ever, never typing.
    for (const viewer of ["student-1", "tutor-1"]) {
      expect(counterpartOf(convo, viewer)).not.toBe(viewer);
    }
  });
});

describe("after", () => {
  it("does not skip a second message written in the same millisecond", () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    const where = after({ at, id: "msg-a" });

    // A sibling row at the identical timestamp has to survive the filter, and
    // only the id clause can let it through.
    const sibling = { createdAt: at, id: "msg-b" };
    const matches =
      sibling.createdAt > where.OR[0].createdAt.gt ||
      (sibling.createdAt.getTime() === where.OR[1].createdAt.getTime() &&
        sibling.id > where.OR[1].id.gt);

    expect(matches).toBe(true);
    // And `gt` on the timestamp alone would have excluded it — which is the
    // defect this clause exists to prevent.
    expect(sibling.createdAt > at).toBe(false);
  });

  it("excludes the row the cursor is sitting on", () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    const where = after({ at, id: "msg-a" });
    expect("msg-a" > where.OR[1].id.gt).toBe(false);
  });

  it("bounds the timestamp outside the OR, so the index starts at the cursor", () => {
    // Postgres does not derive a range from an OR; without the plain bound a
    // page deep in a long thread walks the index from the thread's far end.
    const at = new Date("2026-01-01T00:00:00.000Z");
    expect(after({ at, id: "m" }).createdAt).toEqual({ gte: at });
    expect(before({ at, id: "m" }).createdAt).toEqual({ lte: at });
  });
});

describe("before", () => {
  it("keeps an older sibling from the same millisecond, and drops the cursor's own row", () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    const where = before({ at, id: "msg-b" });
    expect(where.OR[1]).toEqual({ createdAt: at, id: { lt: "msg-b" } });
    expect("msg-a" < where.OR[1].id.lt).toBe(true);
    expect("msg-b" < where.OR[1].id.lt).toBe(false);
  });
});

describe("backoff", () => {
  it("doubles from the base, stops at the cap, and lands in the upper half of either", () => {
    const low = () => 0;
    const high = () => 1;
    expect(backoff(0, 5_000, 60_000, low)).toBe(2_500);
    expect(backoff(0, 5_000, 60_000, high)).toBe(5_000);
    expect(backoff(2, 5_000, 60_000, high)).toBe(20_000);
    expect(backoff(10, 5_000, 60_000, high)).toBe(60_000);
    expect(backoff(10, 5_000, 60_000, low)).toBe(30_000);
  });
});

describe("encode", () => {
  it("writes an id line when one is supplied", () => {
    expect(encode({ event: "message", data: { a: 1 }, id: "1700000000000" })).toBe(
      'id: 1700000000000\nevent: message\ndata: {"a":1}\n\n',
    );
  });

  it("omits the id line otherwise", () => {
    // `ready`, `presence` and `reconnect` are not resumable positions, so they
    // must not move the browser's Last-Event-ID.
    expect(encode({ event: "ready", data: null })).toBe("event: ready\ndata: null\n\n");
  });
});

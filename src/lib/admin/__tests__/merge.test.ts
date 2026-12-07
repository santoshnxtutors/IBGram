import { describe, expect, it } from "vitest";

import { mergeRefusal, splitByConflict } from "../merge";

const student = (id: string, extra: Partial<{ deletedAt: Date | null; isTutor: boolean; isStaff: boolean }> = {}) => ({
  id,
  deletedAt: null,
  isTutor: false,
  isStaff: false,
  ...extra,
});

describe("mergeRefusal", () => {
  it("allows two live student accounts", () => {
    expect(mergeRefusal(student("a"), student("b"))).toBeNull();
  });

  it("refuses the same account, a missing one, a deleted one, a tutor or a staff login", () => {
    expect(mergeRefusal(student("a"), student("a"))).toMatch(/same account/);
    expect(mergeRefusal(student("a"), null)).toMatch(/No student matches/);
    expect(mergeRefusal(null, student("b"))).toMatch(/no longer exists/);
    expect(mergeRefusal(student("a"), student("b", { deletedAt: new Date() }))).toMatch(/already deleted/);
    expect(mergeRefusal(student("a"), student("b", { isTutor: true }))).toMatch(/tutor/);
    expect(mergeRefusal(student("a", { isStaff: true }), student("b"))).toMatch(/staff/);
  });
});

describe("splitByConflict", () => {
  it("keeps rows the survivor already holds under the unique key out of the move", () => {
    const rows = [
      { id: "c1", tutorId: "t1" },
      { id: "c2", tutorId: "t2" },
    ];
    const { move, conflict } = splitByConflict(rows, (r) => r.tutorId, new Set(["t2"]));
    expect(move.map((r) => r.id)).toEqual(["c1"]);
    expect(conflict.map((r) => r.id)).toEqual(["c2"]);
  });
});

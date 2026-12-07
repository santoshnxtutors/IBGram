import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { evaluate } from "../conditions";
import type { ConditionNode, ConditionOp } from "../types";

/**
 * The and/or tree.
 *
 * Every rule in the engine passes through `evaluate`, so a mistake here is not
 * one wrong rule, it is every rule being quietly wrong in the same direction —
 * either nothing fires, or an action lands on records nobody selected. The
 * expectations below are worked out by hand from the subject and the pinned
 * clock, never by running the implementation and recording what it said.
 *
 * `now` is pinned rather than taken from the system clock so the `older-than` /
 * `newer-than` boundary cases mean something: an age computed against a moving
 * clock is a test that passes at 11:59 and fails at 12:00.
 *
 * No `vi.mock("server-only")` and no `@/lib/db` mock: this module imports
 * neither. It is pure logic over a plain object, which is the point of keeping
 * it separate from the executor.
 */

const NOW = new Date("2026-03-10T12:00:00.000Z");

/** Ages relative to NOW, so the arithmetic in each assertion is visible. */
const THIRTY_MINUTES_AGO = new Date("2026-03-10T11:30:00.000Z");
const SIXTY_MINUTES_AGO = new Date("2026-03-10T11:00:00.000Z");
const NINETY_MINUTES_AGO = new Date("2026-03-10T10:30:00.000Z");
const AN_HOUR_FROM_NOW = new Date("2026-03-10T13:00:00.000Z");

/**
 * One lead, with a field for every interesting shape.
 *
 * `codeText` holds the string "10" because that is the coercion trap: in plain
 * JS `"10" > 9` is true, and a rule reading "over 9" off a text column must not
 * depend on which spelling the data happens to use.
 */
const lead: Record<string, unknown> = {
  status: "new",
  city: "Gurgaon",
  score: 10,
  sessionsLeft: 0,
  flagged: false,
  note: null,
  blank: "   ",
  tags: ["ib", "maths"],
  emptyTags: [],
  codeText: "10",
  createdAt: SIXTY_MINUTES_AGO,
  seenAtIso: "2026-03-10T11:30:00.000Z",
  tutor: { city: "Delhi", rating: 4.5 },
  owner: null,
  meta: { nested: { deep: "yes" } },
};

function leaf(field: string, op: ConditionOp, value?: unknown): ConditionNode {
  return { field, op, value };
}

/** `evaluate` against the standard lead, which is most of the suite. */
function match(node: ConditionNode): boolean {
  return evaluate(node, lead, NOW);
}

describe("the empty tree", () => {
  /**
   * `{}` matching everything is the documented contract in types.ts, not an
   * accident of the walk. The alternative — empty matches nothing — makes a
   * half-built rule look like a working one that never fires, which is the
   * harder bug to find.
   */
  it("matches any subject, including none at all", () => {
    expect(evaluate({}, lead, NOW)).toBe(true);
    expect(evaluate({}, {}, NOW)).toBe(true);
    expect(evaluate({}, null, NOW)).toBe(true);
  });

  it("is still the empty tree underneath a not", () => {
    expect(evaluate({ not: {} }, lead, NOW)).toBe(false);
  });

  it("matches nothing when the node carries keys we do not understand", () => {
    // A newer builder's output, or a hand-edited row. Matching every record on
    // a node this version cannot read is the expensive way to be wrong.
    expect(evaluate({ whenever: true } as unknown as ConditionNode, lead, NOW)).toBe(false);
  });
});

describe("vacuous truth", () => {
  /**
   * "All of nothing" holds — there is no condition left unsatisfied. "One of
   * nothing" cannot — no condition succeeded. The two empty lists therefore
   * disagree, which is the part people expect to be symmetrical.
   */
  it("gives all: [] true and any: [] false", () => {
    expect(evaluate({ all: [] }, lead, NOW)).toBe(true);
    expect(evaluate({ any: [] }, lead, NOW)).toBe(false);
  });

  it("keeps that result when the empty list is nested", () => {
    expect(evaluate({ all: [{ any: [] }] }, lead, NOW)).toBe(false);
    expect(evaluate({ any: [{ all: [] }] }, lead, NOW)).toBe(true);
    expect(evaluate({ not: { any: [] } }, lead, NOW)).toBe(true);
  });

  it("holds for a null subject too, since neither list reads a field", () => {
    expect(evaluate({ all: [] }, null, NOW)).toBe(true);
    expect(evaluate({ any: [] }, null, NOW)).toBe(false);
  });
});

describe("nesting", () => {
  /**
   * status = "new" AND (city = "Mumbai" OR (city = "Gurgaon" AND NOT score < 5))
   *
   * By hand on the lead: "new" = "new" is true. "Gurgaon" is not "Mumbai", so
   * the left arm of the `any` fails and everything rests on the right: city
   * matches, score is 10, `10 < 5` is false, `not` makes it true. The inner
   * `all` is true, so the `any` is true, so the whole tree is true.
   */
  const tree: ConditionNode = {
    all: [
      leaf("status", "eq", "new"),
      {
        any: [
          leaf("city", "eq", "Mumbai"),
          {
            all: [leaf("city", "eq", "Gurgaon"), { not: leaf("score", "lt", 5) }],
          },
        ],
      },
    ],
  };

  it("evaluates four levels deep", () => {
    expect(match(tree)).toBe(true);
  });

  it("fails when the deepest leaf flips", () => {
    // score 3 makes `3 < 5` true, the `not` false, the inner all false, the any
    // false, and the outer all false — one leaf, five levels of consequence.
    expect(evaluate(tree, { ...lead, score: 3 }, NOW)).toBe(false);
  });

  it("fails when the top leaf flips, whatever the branch below says", () => {
    expect(evaluate(tree, { ...lead, status: "won" }, NOW)).toBe(false);
  });

  it("cancels a double negation", () => {
    expect(match({ not: { not: leaf("status", "eq", "new") } })).toBe(true);
    expect(match({ not: { not: leaf("status", "eq", "won") } })).toBe(false);
  });

  it("short-circuits without tripping over a missing field", () => {
    // A missing field is false, not a throw, so an `any` whose first arm names
    // a column the subject does not have still reaches its second arm.
    expect(match({ any: [leaf("nope", "eq", "x"), leaf("status", "eq", "new")] })).toBe(true);
    expect(match({ all: [leaf("nope", "eq", "x"), leaf("status", "eq", "new")] })).toBe(false);
  });
});

/**
 * Every op, against a field that matches, a field that is MISSING, and a field
 * that is NULL.
 *
 * The `hit` column is a value chosen to make that op true, so the missing and
 * null rows prove something about field lookup rather than about a value that
 * never matched anyway. The op list is spelled out here rather than imported
 * from the module, because a table generated from the implementation's own list
 * would keep passing if an op were quietly dropped.
 */
const OP_MATRIX: { op: ConditionOp; value: unknown; hit: unknown; onNull: boolean }[] = [
  { op: "eq", value: "x", hit: "x", onNull: false },
  // null is not "x", and that rule should fire: these are the rows an operator
  // most wants to catch, not skip.
  { op: "neq", value: "x", hit: "y", onNull: true },
  { op: "gt", value: 5, hit: 10, onNull: false },
  // The `null >= 5` trap. In plain JS `null >= 0` is true; here it must not be.
  { op: "gte", value: 5, hit: 5, onNull: false },
  { op: "lt", value: 5, hit: 1, onNull: false },
  { op: "lte", value: 5, hit: 5, onNull: false },
  { op: "contains", value: "at", hit: "maths", onNull: false },
  { op: "not-contains", value: "zz", hit: "maths", onNull: true },
  { op: "in", value: ["a", "b"], hit: "b", onNull: false },
  { op: "not-in", value: ["a", "b"], hit: "c", onNull: true },
  { op: "is-set", value: undefined, hit: "x", onNull: false },
  { op: "is-empty", value: undefined, hit: "", onNull: true },
  { op: "older-than-minutes", value: 60, hit: NINETY_MINUTES_AGO, onNull: false },
  { op: "newer-than-minutes", value: 60, hit: THIRTY_MINUTES_AGO, onNull: false },
];

describe("the op matrix", () => {
  it("covers all fourteen ops", () => {
    expect(OP_MATRIX).toHaveLength(14);
    expect(new Set(OP_MATRIX.map((row) => row.op)).size).toBe(14);
  });

  for (const { op, value, hit, onNull } of OP_MATRIX) {
    it(`${op}: matches its value, is false on a missing field, and is ${onNull} on a null one`, () => {
      expect(evaluate(leaf("probe", op, value), { probe: hit }, NOW)).toBe(true);
      expect(evaluate(leaf("probe", op, value), { other: hit }, NOW)).toBe(false);
      expect(evaluate(leaf("probe", op, value), { probe: null }, NOW)).toBe(onNull);
    });
  }
});

describe("missing against null", () => {
  /**
   * The asymmetry the whole module turns on: `is-empty` is NOT `!is-set`. A
   * field the record does not have is false for both, because "this lead's note
   * is blank" and "this subject type has no note column" are different
   * statements and only the first should drive an action.
   */
  it("reports a null field as empty and a missing field as neither", () => {
    expect(match(leaf("note", "is-empty"))).toBe(true);
    expect(match(leaf("note", "is-set"))).toBe(false);
    expect(match(leaf("nope", "is-empty"))).toBe(false);
    expect(match(leaf("nope", "is-set"))).toBe(false);
  });

  it("treats blank text and an empty list as empty", () => {
    expect(match(leaf("blank", "is-empty"))).toBe(true);
    expect(match(leaf("emptyTags", "is-empty"))).toBe(true);
    expect(match(leaf("tags", "is-empty"))).toBe(false);
  });

  it("treats zero and false as values, not absences", () => {
    // A package down to its last session has sessionsLeft 0. If that read as
    // empty, "no amount recorded" would match every consumed package.
    expect(match(leaf("sessionsLeft", "is-set"))).toBe(true);
    expect(match(leaf("sessionsLeft", "is-empty"))).toBe(false);
    expect(match(leaf("flagged", "is-set"))).toBe(true);
    expect(match(leaf("flagged", "is-empty"))).toBe(false);
  });

  it("refuses eq against null, which is what is-empty is for", () => {
    expect(match(leaf("note", "eq", null))).toBe(false);
    expect(match(leaf("note", "in", [null]))).toBe(false);
  });
});

describe("a null subject", () => {
  const EVERY_OP = OP_MATRIX.map((row) => row.op);

  it("makes every leaf false", () => {
    for (const op of EVERY_OP) {
      expect(evaluate(leaf("status", op, "new"), null, NOW)).toBe(false);
    }
  });

  it("makes is-empty false as well, since there is no field to be empty", () => {
    expect(evaluate(leaf("note", "is-empty"), null, NOW)).toBe(false);
  });

  it("still matches the empty tree, because there is nothing to contradict", () => {
    expect(evaluate({}, null, NOW)).toBe(true);
  });

  it("makes a negated leaf true, because the leaf itself is false", () => {
    // Worth pinning: `not` inverts the leaf's answer and does not get a say in
    // how a missing subject was read.
    expect(evaluate({ not: leaf("status", "eq", "new") }, null, NOW)).toBe(true);
  });
});

describe("comparison without coercion", () => {
  /**
   * The headline trap. `"10" > 9` is true in JavaScript, so a naive engine
   * would fire "score over 9" on a text column holding "10" and not on one
   * holding "9" — inconsistently, depending on the row.
   */
  it("does not let a string beat a number numerically", () => {
    expect(match(leaf("codeText", "gt", 9))).toBe(false);
    expect(match(leaf("codeText", "gte", 9))).toBe(false);
    // Compared as text instead: "10" sorts before "9" on its first character.
    expect(match(leaf("codeText", "lt", 9))).toBe(true);
  });

  it("compares two numbers as numbers", () => {
    expect(match(leaf("score", "gt", 9))).toBe(true);
    expect(match(leaf("score", "gt", 10))).toBe(false);
    expect(match(leaf("score", "gte", 10))).toBe(true);
    expect(match(leaf("score", "lt", 10.5))).toBe(true);
    expect(match(leaf("score", "lte", 10))).toBe(true);
  });

  it("over-matches when a numeric filter arrives as a string, which is why callers must coerce", () => {
    /**
     * The campaign audience bug, pinned at the engine boundary.
     *
     * `tutor.rating` is 4.5. A saved view of "rating >= 10" excludes this
     * record. The campaign translator copied the view's value verbatim as the
     * STRING "10", and with only one side numeric this module falls back to
     * text: "4.5" > "10", because "4" sorts after "1" on the first character.
     * So `gte` passed and the record was swept into the audience — an audience
     * LARGER than the view described, which for a campaign means emailing
     * people the operator deliberately excluded.
     *
     * The leading digit is what decides it, which is why this is so easy to
     * miss: 0, 1 and anything starting with "1" happen to sort correctly
     * against "10" and look fine in a spot check.
     *
     * The engine is not wrong here; text fallback is the documented and
     * tested behaviour directly above. The caller was wrong to hand it a
     * string, and `typedValue` in `reply-actions.ts` now coerces by the
     * view's own field type. This asserts both halves so the hazard cannot be
     * reintroduced by "simplifying" that coercion away.
     */
    expect(match(leaf("tutor.rating", "gte", "10"))).toBe(true);
    expect(match(leaf("tutor.rating", "gte", 10))).toBe(false);
  });

  it("compares two strings as text", () => {
    expect(match(leaf("city", "gt", "Delhi"))).toBe(true);
    expect(match(leaf("city", "lt", "Mumbai"))).toBe(true);
  });

  it("matches a number field against the string a form submitted", () => {
    // eq and the ordering ops agree with each other: exactly one of lt/eq/gt
    // holds for any pair this module will compare. A strict === here would
    // make every rule built from an untyped text input silently never match.
    expect(match(leaf("score", "eq", "10"))).toBe(true);
    expect(match(leaf("score", "neq", "10"))).toBe(false);
  });

  it("refuses to order values that are not comparable at all", () => {
    expect(match(leaf("tutor", "gt", 1))).toBe(false);
    expect(match(leaf("tutor", "lt", 1))).toBe(false);
    // Two objects are not equal just because both stringify to [object Object].
    expect(match(leaf("tutor", "eq", { city: "Delhi", rating: 4.5 }))).toBe(false);
  });

  it("compares a Decimal money column as an amount", () => {
    // A money column arrives as a Decimal. Text ordering would put 9000 above
    // 10000, and a float conversion is what src/lib/money exists to prevent, so
    // a value-band rule has to be checked rather than assumed.
    const payment = { amount: new Prisma.Decimal("10000.50") };
    expect(evaluate(leaf("amount", "gt", 9000), payment, NOW)).toBe(true);
    expect(evaluate(leaf("amount", "gt", "20000"), payment, NOW)).toBe(false);
    expect(evaluate(leaf("amount", "eq", "10000.50"), payment, NOW)).toBe(true);
    expect(evaluate(leaf("amount", "gt", "not an amount"), payment, NOW)).toBe(false);
  });
});

describe("contains and in", () => {
  it("reads contains as a substring over text", () => {
    expect(match(leaf("city", "contains", "urga"))).toBe(true);
    expect(match(leaf("city", "contains", "Delhi"))).toBe(false);
  });

  it("does not fold case, here or anywhere", () => {
    expect(match(leaf("city", "contains", "gurga"))).toBe(false);
    expect(match(leaf("city", "eq", "gurgaon"))).toBe(false);
  });

  it("reads contains as membership over a list", () => {
    expect(match(leaf("tags", "contains", "ib"))).toBe(true);
    expect(match(leaf("tags", "contains", "chemistry"))).toBe(false);
    expect(match(leaf("emptyTags", "contains", "ib"))).toBe(false);
  });

  it("is false for contains against a value that is neither", () => {
    expect(match(leaf("score", "contains", "1"))).toBe(false);
    expect(match(leaf("city", "contains", null))).toBe(false);
  });

  it("negates contains over a present field only", () => {
    expect(match(leaf("city", "not-contains", "Delhi"))).toBe(true);
    expect(match(leaf("city", "not-contains", "urga"))).toBe(false);
    expect(match(leaf("note", "not-contains", "x"))).toBe(true);
    // The important one: a rule naming a field this record does not have must
    // not fire on every record in the table.
    expect(match(leaf("nope", "not-contains", "x"))).toBe(false);
  });

  it("handles in and not-in over a list of values", () => {
    expect(match(leaf("status", "in", ["new", "contacted"]))).toBe(true);
    expect(match(leaf("status", "in", ["won", "lost"]))).toBe(false);
    expect(match(leaf("status", "not-in", ["won", "lost"]))).toBe(true);
    expect(match(leaf("status", "not-in", ["new"]))).toBe(false);
    expect(match(leaf("score", "in", [10, 20]))).toBe(true);
  });

  it("refuses both halves when the list was never filled in", () => {
    // A `not-in` with a non-list value would otherwise match every record,
    // which is the worst outcome available when the action is an email.
    expect(match(leaf("status", "in", "new"))).toBe(false);
    expect(match(leaf("status", "not-in", "won"))).toBe(false);
    expect(match(leaf("status", "not-in", undefined))).toBe(false);
  });
});

describe("dotted field paths", () => {
  it("reads through nested objects", () => {
    expect(match(leaf("tutor.city", "eq", "Delhi"))).toBe(true);
    expect(match(leaf("tutor.rating", "gte", 4))).toBe(true);
    expect(match(leaf("meta.nested.deep", "eq", "yes"))).toBe(true);
    expect(match(leaf("tags.0", "eq", "ib"))).toBe(true);
  });

  it("treats a path through a null as missing, not as null", () => {
    // `owner.name` on a lead with no owner has no name at all. Reporting it as
    // an explicit null would make an is-empty rule fire on every unassigned
    // lead, which is the opposite of what "the owner's name is blank" means.
    expect(match(leaf("owner.name", "is-set"))).toBe(false);
    expect(match(leaf("owner.name", "is-empty"))).toBe(false);
    expect(match(leaf("owner.name", "eq", "x"))).toBe(false);
    expect(match(leaf("owner.name", "neq", "x"))).toBe(false);
  });

  it("stops at a leg that is not an object", () => {
    expect(match(leaf("status.extra", "eq", "x"))).toBe(false);
    expect(match(leaf("tutor.city.deeper", "is-set"))).toBe(false);
  });

  it("is false for a nested field the object does not have", () => {
    expect(match(leaf("tutor.phone", "is-set"))).toBe(false);
    expect(match(leaf("tutor.phone", "eq", "x"))).toBe(false);
  });

  it("does not reach the prototype", () => {
    // Own properties only, so a hand-edited rule cannot read machinery off
    // Object.prototype and compare against it.
    expect(match(leaf("constructor", "is-set"))).toBe(false);
    expect(match(leaf("tutor.toString", "is-set"))).toBe(false);
  });
});

describe("older-than and newer-than", () => {
  /**
   * Ages are against the pinned NOW of 12:00:00Z, so each expectation is
   * arithmetic you can check: createdAt is 11:00, which is 60 minutes old.
   */
  it("includes the boundary on the older side and excludes it on the newer", () => {
    // An exact hit matters. The scheduler sweeps on a tick and timestamps are
    // stored to the second, so "escalate at 2h" has to catch the row that is
    // exactly 60 minutes old rather than leave it for the next pass.
    expect(match(leaf("createdAt", "older-than-minutes", 60))).toBe(true);
    expect(match(leaf("createdAt", "newer-than-minutes", 60))).toBe(false);
  });

  it("splits a younger record the other way", () => {
    expect(match(leaf("createdAt", "older-than-minutes", 61))).toBe(false);
    expect(match(leaf("createdAt", "newer-than-minutes", 61))).toBe(true);
    expect(match(leaf("createdAt", "older-than-minutes", 30))).toBe(true);
  });

  it("is exact complements, with no gap between them", () => {
    for (const minutes of [0, 30, 59, 60, 61, 120]) {
      const older = match(leaf("createdAt", "older-than-minutes", minutes));
      const newer = match(leaf("createdAt", "newer-than-minutes", minutes));
      expect(older).toBe(!newer);
    }
  });

  it("reads an ISO string field", () => {
    // seenAtIso is 11:30, so 30 minutes old.
    expect(match(leaf("seenAtIso", "older-than-minutes", 30))).toBe(true);
    expect(match(leaf("seenAtIso", "older-than-minutes", 31))).toBe(false);
    expect(match(leaf("seenAtIso", "newer-than-minutes", 45))).toBe(true);
  });

  it("calls a future date newer and never older", () => {
    const booking = { scheduledAt: AN_HOUR_FROM_NOW };
    expect(evaluate(leaf("scheduledAt", "older-than-minutes", 1), booking, NOW)).toBe(false);
    expect(evaluate(leaf("scheduledAt", "newer-than-minutes", 1), booking, NOW)).toBe(true);
  });

  it("is false for a value that is not a date, rather than inventing one", () => {
    // Date.parse("10") is December 2001 in V8 and Date.parse("Gurgaon") is NaN.
    // Neither should produce an age, so a rule pointed at a text column
    // declines to match instead of comparing a fabricated timestamp.
    expect(match(leaf("codeText", "older-than-minutes", 60))).toBe(false);
    expect(match(leaf("city", "older-than-minutes", 60))).toBe(false);
    expect(match(leaf("score", "older-than-minutes", 60))).toBe(false);
    expect(match(leaf("note", "older-than-minutes", 60))).toBe(false);
    expect(match(leaf("tutor", "newer-than-minutes", 60))).toBe(false);
    expect(evaluate(leaf("d", "older-than-minutes", 60), { d: new Date("nonsense") }, NOW)).toBe(
      false,
    );
  });

  it("is false when the minutes themselves are unusable", () => {
    // Number(null) and Number("") are both 0, which would read as "older than
    // zero minutes" and match every row carrying a date.
    expect(match(leaf("createdAt", "older-than-minutes", null))).toBe(false);
    expect(match(leaf("createdAt", "older-than-minutes", ""))).toBe(false);
    expect(match(leaf("createdAt", "older-than-minutes", "soon"))).toBe(false);
    expect(match(leaf("createdAt", "older-than-minutes", -30))).toBe(false);
    expect(match(leaf("createdAt", "newer-than-minutes", undefined))).toBe(false);
  });

  it("accepts minutes a form stored as a string", () => {
    expect(match(leaf("createdAt", "older-than-minutes", "60"))).toBe(true);
    expect(match(leaf("createdAt", "newer-than-minutes", "90"))).toBe(true);
  });

  it("moves with the clock it is given, not with the system clock", () => {
    const later = new Date("2026-03-10T14:00:00.000Z");
    expect(evaluate(leaf("createdAt", "older-than-minutes", 120), lead, NOW)).toBe(false);
    expect(evaluate(leaf("createdAt", "older-than-minutes", 120), lead, later)).toBe(true);
  });
});

describe("a realistic rule", () => {
  /**
   * "Unanswered lead at 2h escalates", from the starter set: still unassigned,
   * created at least 120 minutes ago, and not one of the statuses that are
   * already finished with.
   */
  const unansweredAt2h: ConditionNode = {
    all: [
      leaf("assignedToId", "is-empty"),
      leaf("createdAt", "older-than-minutes", 120),
      leaf("status", "not-in", ["won", "lost", "spam"]),
    ],
  };

  const stale = {
    assignedToId: null,
    createdAt: new Date("2026-03-10T09:00:00.000Z"),
    status: "new",
  };

  it("fires on a three-hour-old unassigned lead", () => {
    expect(evaluate(unansweredAt2h, stale, NOW)).toBe(true);
  });

  it("does not fire once the lead has an owner", () => {
    expect(evaluate(unansweredAt2h, { ...stale, assignedToId: "staff_1" }, NOW)).toBe(false);
  });

  it("does not fire on a lead that is only an hour old", () => {
    expect(evaluate(unansweredAt2h, { ...stale, createdAt: SIXTY_MINUTES_AGO }, NOW)).toBe(false);
  });

  it("does not fire on a lead already marked lost", () => {
    expect(evaluate(unansweredAt2h, { ...stale, status: "lost" }, NOW)).toBe(false);
  });

  it("does not fire when the row was selected without assignedToId", () => {
    // The guard against a half-selected subject: a missing column must not read
    // as "unassigned" and escalate every lead in the table.
    const selectedWithoutOwner = { createdAt: stale.createdAt, status: stale.status };
    expect(evaluate(unansweredAt2h, selectedWithoutOwner, NOW)).toBe(false);
  });
});

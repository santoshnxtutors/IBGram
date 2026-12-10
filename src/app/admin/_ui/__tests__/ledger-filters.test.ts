/**
 * The filter compiler is the one place in the console where a query string is
 * turned into a database query, so these tests are as much a security fixture
 * as a unit test: the URL is attacker-controlled, and `toPrismaWhere` is what
 * stands between it and `prisma.findMany`.
 *
 * Four things are pinned here:
 *   1. A value can contain the encoding's own separators and still survive a
 *      round trip, because a search term legitimately contains `:` and `|`.
 *   2. A hand-edited or truncated `?f=` degrades to fewer filters, never to an
 *      exception and never to a silently wider result set.
 *   3. A key the surface did not publish cannot reach the compiled `where` at
 *      all — not as an ignored branch, not as an empty object, not anywhere in
 *      the serialised output.
 *   4. `filtersTouchPii` fires only for fields actually marked as personal
 *      data, since the export gate is built on it.
 */
import { describe, expect, it } from "vitest";

import {
  type FilterClause,
  type FilterField,
  describeFilters,
  filtersTouchPii,
  heldFields,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../ledger-filters";

const FIELDS: readonly FilterField[] = [
  { key: "name", label: "Name", type: "text", pii: true },
  { key: "sourcePage", label: "Source page", type: "text", nullable: true },
  { key: "rating", label: "Rating", type: "number", nullable: true },
  {
    key: "status",
    label: "Status",
    type: "enum",
    options: [
      { value: "open", label: "Open" },
      { value: "closed", label: "Closed" },
    ],
  },
  { key: "score", label: "Score", type: "number" },
  { key: "createdAt", label: "Created", type: "date" },
  { key: "verified", label: "Verified", type: "boolean" },
  // Nested through a relation — the only way a surface may reach another table.
  { key: "username", label: "Username", type: "text", path: "user.username" },
];

/** `AND` branches, typed loosely enough to inspect a single leaf. */
function andOf(where: Record<string, unknown>): Array<Record<string, unknown>> {
  return (where.AND ?? []) as Array<Record<string, unknown>>;
}

describe("serialiseFilters → parseFilters round trip", () => {
  it("returns the identical clause array", () => {
    const clauses: FilterClause[] = [
      { key: "status", op: "is", value: "open" },
      { key: "name", op: "contains", value: "asha" },
      { key: "score", op: "between", value: ["1", "5"] },
      { key: "createdAt", op: "empty" },
    ];
    expect(parseFilters(serialiseFilters(clauses))).toEqual(clauses);
  });

  it("survives values containing the separators ~ : | and backslashes", () => {
    const clauses: FilterClause[] = [
      // The three separators plus a backslash, in one value and in a list.
      { key: "sourcePage", op: "contains", value: "a~b:c|d\\e" },
      { key: "status", op: "in", value: ["o|pen", "clo:sed", "ar~chived", "back\\slash"] },
      // A value that already looks like an escape sequence must not be decoded
      // as one: `\t` here is backslash-then-t, not a tilde.
      { key: "name", op: "is", value: "\\t\\c\\p\\\\" },
      { key: "sourcePage", op: "startsWith", value: "\\" },
    ];
    expect(parseFilters(serialiseFilters(clauses))).toEqual(clauses);
  });

  it("escapes separators in the key as well as the value", () => {
    // Keys come from an allow-list in practice; the encoding must still be
    // lossless, or a future key with punctuation would corrupt the clause
    // after it rather than being rejected by validateFilters.
    const clauses: FilterClause[] = [{ key: "we:ird~key|x\\y", op: "is", value: "x" }];
    expect(parseFilters(serialiseFilters(clauses))).toEqual(clauses);
  });

  it("encodes nothing for an empty clause list", () => {
    expect(serialiseFilters([])).toBeNull();
    expect(parseFilters(null)).toEqual([]);
    expect(parseFilters(undefined)).toEqual([]);
    expect(parseFilters("")).toEqual([]);
  });

  it("reads the first value when Next hands over a repeated param", () => {
    expect(parseFilters(["status:is:open", "status:is:closed"])).toEqual([
      { key: "status", op: "is", value: "open" },
    ]);
  });
});

describe("parseFilters on malformed input", () => {
  const RAW = [
    "status:is:open", // valid
    "", // empty chunk from a doubled separator
    "garbage", // no operator
    "name:nope:x", // operator that does not exist
    "score:between:1", // `between` with one bound
    "score:between:1|2|3", // `between` with three
    "name:is", // value-taking operator with no value
    "name:contains:asha", // valid
    "status:empty", // valid, takes no value
  ].join("~");

  it("does not throw", () => {
    expect(() => parseFilters(RAW)).not.toThrow();
    expect(() => parseFilters("::::")).not.toThrow();
    expect(() => parseFilters("~~~")).not.toThrow();
    // A truncated escape at the very end of the string.
    expect(() => parseFilters("name:is:abc\\")).not.toThrow();
  });

  it("keeps the valid clauses in the same string", () => {
    expect(parseFilters(RAW)).toEqual([
      { key: "status", op: "is", value: "open" },
      { key: "name", op: "contains", value: "asha" },
      { key: "status", op: "empty" },
    ]);
  });

  it("drops a clause whose value is empty", () => {
    // Why FilterSheet refuses to apply an unfinished row: an empty value
    // serialises to `name:is:` and comes back as nothing at all, so the filter
    // would look applied and silently match everything.
    expect(parseFilters(serialiseFilters([{ key: "name", op: "is", value: "" }]))).toEqual([]);
    expect(parseFilters(serialiseFilters([{ key: "score", op: "between", value: ["1", ""] }]))).toEqual([]);
  });
});

describe("validateFilters", () => {
  it("rejects a key the surface never published", () => {
    expect(validateFilters([{ key: "passwordHash", op: "contains", value: "$2b$" }], FIELDS)).toEqual([]);
  });

  it("rejects an operator the field type forbids", () => {
    // `contains` is a text operator; `status` is an enum.
    expect(validateFilters([{ key: "status", op: "contains", value: "ope" }], FIELDS)).toEqual([]);
    // A boolean takes `is` and nothing else.
    expect(validateFilters([{ key: "verified", op: "gt", value: "true" }], FIELDS)).toEqual([]);
  });

  it("rejects an enum value that is not one of the declared options", () => {
    expect(validateFilters([{ key: "status", op: "is", value: "deleted" }], FIELDS)).toEqual([]);
    // One bad entry condemns the clause: a partially honoured `in` would match
    // a different set than the one the operator asked for.
    expect(validateFilters([{ key: "status", op: "in", value: ["open", "deleted"] }], FIELDS)).toEqual([]);
  });

  it("keeps the clauses that are allowed", () => {
    const good: FilterClause[] = [
      { key: "status", op: "in", value: ["open", "closed"] },
      // Valueless operators carry nothing to check against the options list.
      { key: "status", op: "empty" },
      { key: "name", op: "contains", value: "asha" },
    ];
    expect(validateFilters([...good, { key: "nope", op: "is", value: "x" }], FIELDS)).toEqual(good);
  });

  it("drops a field narrowed by its own operator list", () => {
    const narrowed: readonly FilterField[] = [
      { key: "status", label: "Status", type: "enum", operators: ["is"] },
    ];
    expect(validateFilters([{ key: "status", op: "in", value: ["open"] }], narrowed)).toEqual([]);
    expect(validateFilters([{ key: "status", op: "is", value: "open" }], narrowed)).toHaveLength(1);
  });
});

describe("toPrismaWhere", () => {
  it("returns an empty object for no clauses", () => {
    expect(toPrismaWhere([], FIELDS)).toEqual({});
  });

  it("builds an AND of every clause", () => {
    const where = toPrismaWhere(
      [
        { key: "status", op: "is", value: "open" },
        { key: "name", op: "contains", value: "asha" },
        { key: "score", op: "gte", value: "3" },
      ],
      FIELDS,
    );
    expect(where).toEqual({
      AND: [
        { status: "open" },
        { name: { contains: "asha", mode: "insensitive" } },
        { score: { gte: 3 } },
      ],
    });
  });

  it("keeps two clauses on the same field instead of merging them", () => {
    // Merged into one object the second bound would overwrite the first and
    // half the range would vanish.
    const where = toPrismaWhere(
      [
        { key: "score", op: "gte", value: "3" },
        { key: "score", op: "lte", value: "9" },
      ],
      FIELDS,
    );
    expect(andOf(where)).toEqual([{ score: { gte: 3 } }, { score: { lte: 9 } }]);
  });

  it("nests a dotted path into { a: { b: … } }", () => {
    const where = toPrismaWhere([{ key: "username", op: "is", value: "ibg" }], FIELDS);
    expect(where).toEqual({ AND: [{ user: { username: "ibg" } }] });
  });

  it("turns between into gte and lte", () => {
    const numeric = toPrismaWhere([{ key: "score", op: "between", value: ["1", "5"] }], FIELDS);
    expect(numeric).toEqual({ AND: [{ score: { gte: 1, lte: 5 } }] });

    const dated = toPrismaWhere(
      [{ key: "createdAt", op: "between", value: ["2026-01-01", "2026-02-01"] }],
      FIELDS,
    );
    const range = andOf(dated)[0]!.createdAt as { gte: Date; lte: Date };
    expect(range.gte).toBeInstanceOf(Date);
    expect(range.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(range.lte.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("drops a bound that is not a number or a date", () => {
    expect(toPrismaWhere([{ key: "score", op: "gt", value: "abc" }], FIELDS)).toEqual({});
    expect(toPrismaWhere([{ key: "createdAt", op: "between", value: ["nope", "2026-01-01"] }], FIELDS)).toEqual({});
  });

  it("matches text case-insensitively", () => {
    const where = toPrismaWhere(
      [
        { key: "name", op: "contains", value: "Asha" },
        { key: "sourcePage", op: "startsWith", value: "/Gurgaon" },
      ],
      FIELDS,
    );
    expect(andOf(where)[0]).toEqual({ name: { contains: "Asha", mode: "insensitive" } });
    expect(andOf(where)[1]).toEqual({ sourcePage: { startsWith: "/Gurgaon", mode: "insensitive" } });
  });

  it("compiles an in-list to a Prisma in", () => {
    expect(toPrismaWhere([{ key: "status", op: "in", value: ["open", "closed"] }], FIELDS)).toEqual({
      AND: [{ status: { in: ["open", "closed"] } }],
    });
    // `in` is not offered for a number, so an "any of" on a numeric column is
    // refused rather than quietly compiled — the operator table is the
    // allow-list, not a suggestion.
    expect(toPrismaWhere([{ key: "score", op: "in", value: ["1", "2"] }], FIELDS)).toEqual({});
  });

  /**
   * These shapes were WRONG and the old assertions locked the bug in: they
   * checked what the compiler produced, never that Prisma would accept it.
   * `{ in: [null, ""] }` is rejected on every column —
   *   "Expected ListStringFieldRefInput or Null, provided (Null, String)" —
   * and `{ column: null }` is rejected on every NOT NULL column. So
   * /admin/leads?f=name:empty returned a 500 in production.
   *
   * Each expectation below has been executed against the live database.
   */
  it("compiles empty on a NOT NULL text column to the empty string alone", () => {
    expect(toPrismaWhere([{ key: "name", op: "empty" }], FIELDS)).toEqual({ AND: [{ name: "" }] });
    expect(toPrismaWhere([{ key: "name", op: "notEmpty" }], FIELDS)).toEqual({
      AND: [{ name: { not: "" } }],
    });
  });

  it("includes the NULL branch only for a nullable text column", () => {
    expect(toPrismaWhere([{ key: "sourcePage", op: "empty" }], FIELDS)).toEqual({
      AND: [{ OR: [{ sourcePage: "" }, { sourcePage: null }] }],
    });
    expect(toPrismaWhere([{ key: "sourcePage", op: "notEmpty" }], FIELDS)).toEqual({
      AND: [{ AND: [{ sourcePage: { not: "" } }, { sourcePage: { not: null } }] }],
    });
  });

  it("compiles a nullable non-text column to a plain null test", () => {
    expect(toPrismaWhere([{ key: "rating", op: "empty" }], FIELDS)).toEqual({ AND: [{ rating: null }] });
    expect(toPrismaWhere([{ key: "rating", op: "notEmpty" }], FIELDS)).toEqual({
      AND: [{ rating: { not: null } }],
    });
  });

  it("never emits `column: null` against a NOT NULL non-text column", () => {
    // Prisma rejects that outright, so the old output 500'd the page.
    const empty = toPrismaWhere([{ key: "createdAt", op: "empty" }], FIELDS);
    expect(JSON.stringify(empty)).not.toContain('"createdAt":null');

    // notEmpty on a NOT NULL column is always true, so it adds no clause —
    // and must therefore not narrow the result set either.
    expect(toPrismaWhere([{ key: "createdAt", op: "notEmpty" }], FIELDS)).toEqual({});
  });

  it("makes `empty` on a NOT NULL non-text column unsatisfiable, not ignored", () => {
    // Dropping it would silently WIDEN the result set: the operator was asked
    // for, cannot match anything, and must return nothing rather than all.
    //
    // The shape is pinned exactly, because the obvious-looking alternatives are
    // not unsatisfiable at all. Measured against the live database:
    //   { AND: [], NOT: {} }   matched every row  — Prisma treats NOT {} as a no-op
    //   { AND: [{ OR: [] }] }  matched every row  — the empty OR is dropped
    //   { AND: [{ col: { in: [] } }] }  matched none  — this one
    const where = toPrismaWhere([{ key: "createdAt", op: "empty" }], FIELDS);
    expect(where).toEqual({ AND: [{ createdAt: { in: [] } }] });
  });

  it("never lets an unknown key reach the output", () => {
    const where = toPrismaWhere(
      [
        { key: "passwordHash", op: "contains", value: "$2b$" },
        { key: "user", op: "is", value: "1" },
        { key: "status", op: "is", value: "open" },
      ],
      FIELDS,
    );
    // Only the allow-listed clause compiles…
    expect(where).toEqual({ AND: [{ status: "open" }] });
    // …and the rejected key appears nowhere in the compiled object, not even as
    // an empty branch. This is the injection guard: anything else means a
    // crafted `?f=` could name a column the surface never published.
    const serialised = JSON.stringify(where);
    expect(serialised).not.toContain("passwordHash");
    expect(serialised).not.toContain("$2b$");
    expect(Object.keys(where)).toEqual(["AND"]);
    for (const branch of andOf(where)) {
      expect(Object.keys(branch)).not.toContain("passwordHash");
    }
  });

  it("ignores a forbidden operator even when the key is allowed", () => {
    expect(toPrismaWhere([{ key: "verified", op: "contains", value: "tru" }], FIELDS)).toEqual({});
  });
});

describe("filtersTouchPii", () => {
  it("is true only when a pii field is used", () => {
    expect(filtersTouchPii([{ key: "status", op: "is", value: "open" }], FIELDS)).toBe(false);
    expect(filtersTouchPii([{ key: "sourcePage", op: "contains", value: "/x" }], FIELDS)).toBe(false);
    expect(filtersTouchPii([], FIELDS)).toBe(false);
    // An unknown key is not personal data — it is not a filter at all.
    expect(filtersTouchPii([{ key: "passwordHash", op: "is", value: "x" }], FIELDS)).toBe(false);

    expect(filtersTouchPii([{ key: "name", op: "contains", value: "asha" }], FIELDS)).toBe(true);
    expect(
      filtersTouchPii(
        [
          { key: "status", op: "is", value: "open" },
          { key: "name", op: "notEmpty" },
        ],
        FIELDS,
      ),
    ).toBe(true);
  });
});

describe("describeFilters", () => {
  it("writes one line per clause, using option labels", () => {
    expect(
      describeFilters(
        [
          { key: "status", op: "in", value: ["open", "closed"] },
          { key: "score", op: "between", value: ["1", "5"] },
          { key: "name", op: "notEmpty" },
          { key: "mystery", op: "is", value: "x" },
        ],
        FIELDS,
      ),
    ).toEqual([
      "Status is any of Open, Closed",
      "Score is between 1 and 5",
      "Name is not empty",
      // Falls back to the raw key rather than rendering an empty chip.
      "mystery is x",
    ]);
  });
});

describe("a field behind a capability", () => {
  const FIELDS: FilterField[] = [
    { key: "status", label: "Status", type: "text" },
    { key: "hourlyRate", label: "Hourly rate", type: "number", nullable: true, capability: "money.rates" },
  ];

  it("is dropped from the clauses of a viewer who does not hold it, so it cannot be an oracle", () => {
    const clauses = parseFilters("hourlyRate:gt:500~status:is:active");

    expect(validateFilters(clauses, FIELDS, new Set(["people.view"])).map((clause) => clause.key)).toEqual(["status"]);
    expect(JSON.stringify(toPrismaWhere(validateFilters(clauses, FIELDS, new Set()), FIELDS))).not.toContain("hourlyRate");
  });

  it("is kept for a viewer who holds it", () => {
    const clauses = parseFilters("hourlyRate:gt:500");

    expect(validateFilters(clauses, FIELDS, new Set(["money.rates"]))).toEqual(clauses);
  });

  it("is left out of the fields a page hands the sheet and the chips", () => {
    expect(heldFields(FIELDS, new Set()).map((field) => field.key)).toEqual(["status"]);
    expect(heldFields(FIELDS, new Set(["money.rates"])).map((field) => field.key)).toEqual(["status", "hourlyRate"]);
  });

  it("stands when no viewer is given, as callers had it before capabilities", () => {
    expect(validateFilters(parseFilters("hourlyRate:gt:500"), FIELDS)).toHaveLength(1);
  });
});

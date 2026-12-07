import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  type FilterClause,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../../_ui/ledger-filters";
import { SURFACES } from "../surfaces";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

/**
 * The command palette must not leak a lead's contact details through its link.
 *
 * `/admin/api/search` masks every address and number it returns: `label` falls
 * back to `maskEmail`, and `detail` is built from `maskEmail` / `maskPhone`.
 * The `href` was the hole. Leads have no detail page, so the result linked to
 * the ledger pre-filtered to the row — and the only field that could name a row
 * was the address:
 *
 *     serialiseFilters([{ key: "email", op: "is", value: email }])
 *     → /admin/leads?f=email%3Ais%3Apriya%40example.com
 *
 * Same response, same viewer: the second line read `p***a@example.com` while
 * the anchor's `href` carried `priya@example.com` in full. Nothing in that path
 * checked `pii.reveal` and nothing wrote a reveal audit row, so any operator
 * holding `people.view` could read addresses out of the DOM — or out of their
 * own browser history, where the URL outlives the session — and the console had
 * no record that they had. A masked label beside an unmasked link is worse than
 * no masking, because it is the masking that makes the surface look safe.
 *
 * The fix is to address the row by its id. These tests cover both halves: that
 * an id filter actually works (otherwise the fix is a link to an empty table),
 * and that no `pii` field can be serialised into a palette link again.
 */

const LEADS = SURFACES.leads;
const ROUTE = path.join(process.cwd(), "src", "app", "admin", "api", "search", "route.ts");

describe("the leads surface can address one row by id", () => {
  it("declares the id field", () => {
    const field = LEADS.filterFields.find((candidate) => candidate.key === "id");
    expect(field, "leads has no `id` filter field — the palette link cannot name a row").toBeDefined();
    expect(field?.pii, "a primary key is not personal data; marking it `pii` would gate exports wrongly").not.toBe(
      true,
    );
  });

  it("round-trips through the URL and compiles to a single-row query", () => {
    const id = "e7c3b0e0-0000-4000-8000-000000000001";
    const serialised = serialiseFilters([{ key: "id", op: "is", value: id }]);
    expect(serialised).toBe(`id:is:${id}`);

    const parsed = parseFilters(serialised);
    const valid = validateFilters(parsed, LEADS.filterFields);
    expect(valid, "the id clause was rejected by validateFilters — the link would filter to nothing").toHaveLength(
      1,
    );

    const where = toPrismaWhere(valid, LEADS.filterFields);
    expect(JSON.stringify(where)).toContain(id);
  });

  it("accepts only `is`, so no operator can compile `{ id: null }`", () => {
    // `empty` against a NOT NULL primary key is a runtime Prisma error, not an
    // empty result set — the same class of bug `filter-nullability.test.ts`
    // exists to catch. Restricting the operators removes the question.
    const field = LEADS.filterFields.find((candidate) => candidate.key === "id");
    expect(field?.operators).toEqual(["is"]);

    const hostile: FilterClause[] = [
      { key: "id", op: "empty" },
      { key: "id", op: "contains", value: "e7c3" },
      { key: "id", op: "not", value: "x" },
    ];
    expect(validateFilters(hostile, LEADS.filterFields)).toEqual([]);
  });
});

describe("the palette link carries no personal data", () => {
  const source = readFileSync(ROUTE, "utf8");

  /** The file with comments stripped: the old call survives in the comment that explains it. */
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

  it("never serialises a pii field into a filter", () => {
    const piiKeys = new Set(
      Object.values(SURFACES)
        .flatMap((surface) => surface.filterFields)
        .filter((field) => field.pii === true)
        .map((field) => field.key),
    );
    expect(piiKeys.size, "no surface declares a pii filter field — this test is measuring nothing").toBeGreaterThan(
      0,
    );

    // Every `key: "<something>"` inside the route's filter construction.
    const used = [...code.matchAll(/key:\s*"([^"]+)"/g)].map((match) => match[1]);
    const leaked = used.filter((key) => piiKeys.has(key));

    expect(
      leaked,
      `the search route builds a filter on ${leaked.join(", ")} — a pii field in a URL is unmasked and unaudited`,
    ).toEqual([]);
  });

  it("builds the lead link from row.id", () => {
    expect(code).toMatch(/key:\s*"id",\s*op:\s*"is",\s*value:\s*row\.id/);
  });

  it("masks every address that reaches the client", () => {
    /**
     * The route reads the real address twice on purpose, and only one of those
     * reads goes anywhere near the response:
     *
     *   - `scoreRecordMatch(query, { ..., email: row.email, ... })` ranks the
     *     results. It returns a number. Typing part of an address has to find
     *     the row, so this read is the feature; nothing about the address
     *     leaves the server.
     *   - `detailOf` and `toRecord` build what is sent, and both hand it to
     *     `maskEmail` on the same line.
     *
     * So the rule is not "never touch the address" — it is that a read which
     * is neither masked nor confined to scoring is a leak, which is exactly
     * what `href` was.
     */
    const unmasked = code
      .split("\n")
      .filter((line) => /row\.email/.test(line))
      .filter((line) => !/maskEmail/.test(line))
      .filter((line) => !/scoreRecordMatch/.test(line));

    expect(
      unmasked,
      `these lines put the real address into the response: ${unmasked.map((line) => line.trim()).join(" | ")}`,
    ).toEqual([]);
  });
});

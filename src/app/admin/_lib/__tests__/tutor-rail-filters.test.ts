import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseFilters, toPrismaWhere, validateFilters } from "../../_ui/ledger-filters";
import { SURFACES } from "../surfaces";

/**
 * The rail on /admin/tutors/ links to filtered queues. `validateFilters` drops
 * a clause naming a field the surface did not publish, silently, so "No login"
 * once linked to `userId:is:null`, filtered nothing, and listed every tutor
 * under a count of 37.
 */
describe("the /admin/tutors/ rail", () => {
  it("links only to filters the tutors surface publishes, and 'No login' means userId null", () => {
    const fields = SURFACES.tutors!.filterFields;
    const source = readFileSync(path.join(process.cwd(), "src/app/admin/tutors/page.tsx"), "utf8");
    const links = [...source.matchAll(/\?f=([^`"'\s]+)/g)].map((match) => match[1]!);

    expect(links).toContain("userId:empty");
    for (const link of links) {
      const clauses = parseFilters(link);
      expect(clauses, link).not.toEqual([]);
      expect(validateFilters(clauses, fields), link).toEqual(clauses);
    }
    expect(toPrismaWhere(parseFilters("userId:empty"), fields)).toEqual({
      AND: [{ OR: [{ userId: "" }, { userId: null }] }],
    });
  });
});

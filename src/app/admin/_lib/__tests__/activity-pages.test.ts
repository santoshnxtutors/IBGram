import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The activity log names who opened which record (audit item 12). Presence
 * ("Last seen") is covered in access.test.ts; this pins the three record pages,
 * which are server components too heavy to render here just to see one call.
 */

const PAGES = [
  ["tutors/[id]/page.tsx", "Tutor"],
  ["students/[id]/page.tsx", "User"],
  ["people/[staffId]/page.tsx", "StaffMember"],
] as const;

describe("record pages log who opened them", () => {
  for (const [file, entityType] of PAGES) {
    it(`${file} writes an ActivityLog row for the ${entityType} it shows`, () => {
      const source = readFileSync(path.join(process.cwd(), "src", "app", "admin", file), "utf8");
      expect(source).toContain('import { recordActivity } from "../../_lib/audit";');
      expect(source).toMatch(new RegExp(`void recordActivity\\(\\{ path: \`/admin/[^\`]+\`, entityType: "${entityType}", entityId: `));
    });
  }
});

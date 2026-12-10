import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * /admin/jobs and its API answer to one capability.
 *
 * The page needed content.edit while the API it calls needed leads.view and
 * leads.manage, so a content editor saw an editor whose every save 404'd, and
 * an admissions executive could publish a careers page through the API without
 * ever being allowed the page. A job role is public careers copy with a draft
 * state, so content.edit is the one gate: the page never touches applicants
 * (those are /admin/job-applications).
 */

const FILES = [
  "src/app/admin/jobs/page.tsx",
  "src/app/admin/api/jobs/route.ts",
  "src/app/admin/api/jobs/[id]/route.ts",
];

describe("/admin/jobs gates", () => {
  it("names content.edit, and only content.edit, in the page and every API handler", () => {
    for (const file of FILES) {
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      const gates = [...source.matchAll(/requireCapability(?:ForApi)?\("([^"]+)"/g)].map((match) => match[1]);
      expect(gates.length, file).toBeGreaterThan(0);
      expect(new Set(gates), file).toEqual(new Set(["content.edit"]));
    }
  });
});

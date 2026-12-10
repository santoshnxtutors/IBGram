// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

/**
 * phase16/010 gives each staff-recorded parental consent its grantor from the
 * `consent.record` audit row, matched on the account it was recorded on. A
 * student merge moves the consent to the survivor while the audit row keeps
 * the old id, so without following `StudentMerge` that consent never counts
 * again (`countsAsRecord` in privacy.ts). Read from the file: no database here.
 */
const SQL = readFileSync(
  path.join(process.cwd(), "database/migrations/phase16/010-consent-grantor-backfill.sql"),
  "utf8",
);

it("matches the audit row through a student merge, and through a chain of them", () => {
  expect(SQL).toMatch(/WITH RECURSIVE merged \("fromId", "toId"\) AS \(\s*SELECT "mergedId", "survivorId" FROM "StudentMerge"/);
  expect(SQL).toMatch(/JOIN "StudentMerge" s ON s\."mergedId" = m\."toId"/);
  expect(SQL).toMatch(/OR \(a\."afterJson"->>'userId', c\."userId"\) IN \(SELECT "fromId", "toId" FROM merged\)/);
  // Still one statement ending the file, so the runner applies it whole.
  expect(SQL.replace(/--.*$/gm, "").trim().split(";").filter((part) => part.trim())).toHaveLength(1);
});

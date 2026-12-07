import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SURFACES, getSurface } from "../surfaces";

/**
 * The table and the bulk runner must agree about what a filter means.
 *
 * This exists because they did not. `bulk-actions.ts` carried its own copy of
 * the leads filter fields and it had already drifted — the copy was missing
 * `phone`, which `surfaces.ts` publishes. The consequence is not a crash:
 *
 *   1. The operator filters leads by phone. The table counts N rows.
 *   2. They press "select all N matching".
 *   3. The bulk runner compiles the SAME filter string against its own, shorter
 *      field list, silently drops the phone clause, and resolves a WIDER set.
 *   4. The bulk edit lands on rows that were never on screen, and the audit
 *      trail faithfully records a change nobody intended to make.
 *
 * Asserted as a structural property rather than through a run, because the
 * failure is a mismatch between two lists and that is exactly what to compare.
 */

describe("bulk actions resolve filters through the surface registry", () => {
  it("every surface the registry describes is used as the source of truth", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/app/admin/_lib/bulk-actions.ts"),
      "utf8",
    );

    // The read sites must go through fieldsFor(), which prefers the registry.
    // A direct `def.filterFields` read is how the two lists drift apart again.
    const directReads = source.match(/\bdef\.filterFields\b/g) ?? [];
    // One is allowed: the fallback inside fieldsFor itself.
    expect(directReads.length, "def.filterFields should only be read inside fieldsFor()").toBe(1);
    expect(source).toContain("getSurface(def.surface)?.filterFields ?? def.filterFields");
  });

  it("the leads surface still publishes the fields the drift was missing", () => {
    const keys = getSurface("leads")!.filterFields.map((field) => field.key);
    for (const key of ["name", "email", "phone", "status", "createdAt"]) {
      expect(keys, `leads should expose ${key}`).toContain(key);
    }
  });

  it("every registry surface marks its contact fields as PII", () => {
    // If a field is filterable but not flagged, an export filtered by it would
    // skip the approval gate.
    for (const surface of Object.values(SURFACES)) {
      for (const field of surface.filterFields) {
        if (/email|phone/i.test(field.key)) expect(field.pii).toBe(true);
      }
    }
  });
});

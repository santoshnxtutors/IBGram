import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** The tutor module must not reach into the admin console's internals. */
const ROOTS = ["src/app/(dashboard)/tutor", "src/components/tutor", "src/lib/tutor", "src/app/api/tutor"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("tutor module boundary", () => {
  it("imports nothing from @/app/admin", () => {
    const offenders = ROOTS.flatMap((root) => sourceFiles(path.join(process.cwd(), root))).filter((file) =>
      readFileSync(file, "utf8").includes("@/app/admin"),
    );
    expect(offenders).toEqual([]);
  });
});

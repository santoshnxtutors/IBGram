/**
 * Nothing in `dashboard/ui.tsx` is allowed to sit there with no caller.
 *
 * This file exists because three components in this folder survived months of
 * review with zero importers: `StatTile`, `ProfileVisibility` and a second
 * `LogoutButton` that was never the one the app rendered. None of them failed
 * typecheck, eslint or any test — an unused export is valid code, so the only
 * thing that would ever have caught them is someone grepping by hand, and
 * nobody does that twice.
 *
 * It matters more here than in a folder that is still being built on, because
 * `dashboard/ui.tsx` is the RETIRED look. Both roles moved to
 * `@/components/student` and `@/components/tutor`, so this module only ever
 * shrinks. A primitive that loses its last caller is finished, not between
 * jobs, and leaving it behind is what makes the next person think the old
 * design language is still in service and import it back.
 *
 * Read as source, in the style of `src/components/student/__tests__/surface-rules.test.ts`:
 * rendering proves a component works, and this is a question about the repo,
 * not about a component.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DASHBOARD = path.join(__dirname, "..");
const SRC = path.join(DASHBOARD, "..", "..");

const UI = readFileSync(path.join(DASHBOARD, "ui.tsx"), "utf8");

/** Every `export function` in ui.tsx, which is the only export shape it uses. */
const EXPORTS = [...UI.matchAll(/^export function (\w+)/gm)].map((m) => m[1]);

/**
 * Both spellings of this module: the alias every current caller uses, and the
 * sibling-relative form a file in this folder could use instead. `ui.tsx` is
 * the only `ui` module under src/, so `./ui` cannot mean anything else.
 *
 * Deliberately lenient — a path this misses would fail the test for a caller
 * that genuinely exists, and a wrong red is worse than a slow delete.
 */
const IMPORTS_UI =
  /import\s*\{([^}]*)\}\s*from\s*["'](?:@\/components\/dashboard\/ui|\.{1,2}\/(?:dashboard\/)?ui)["']/g;

/** Every .ts/.tsx under src/, which is where a React component can be imported from. */
function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, found);
    else if (/\.tsx?$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** Names imported from ui.tsx anywhere in src/, excluding ui.tsx itself. */
const IMPORTED = new Set<string>();
for (const file of sources(SRC)) {
  if (file === path.join(DASHBOARD, "ui.tsx")) continue;
  for (const match of readFileSync(file, "utf8").matchAll(IMPORTS_UI)) {
    for (const name of match[1].split(",")) {
      const bare = name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0];
      if (bare) IMPORTED.add(bare);
    }
  }
}

describe("dashboard/ui.tsx", () => {
  it("is being parsed, not just read", () => {
    // Both halves of this test are regexes over source. If either stops
    // matching, every assertion below passes over an empty list, which is the
    // quietest way for a test like this to stop testing.
    expect(EXPORTS, "no `export function` found in ui.tsx — has the export style changed?").not.toHaveLength(0);
    expect(IMPORTED.size, "no imports of dashboard/ui found anywhere in src/ — has the path moved?").toBeGreaterThan(0);
  });

  it("exports nothing that no file imports", () => {
    for (const name of EXPORTS) {
      expect(
        IMPORTED.has(name),
        `dashboard/ui.tsx exports ${name} and no file in src/ imports it. This module is the ` +
          `retired dashboard look and only shrinks: delete ${name} rather than leave it for ` +
          `someone to find and reuse. (If you just removed its last caller — the AccountSettings ` +
          `chrome branch was the only thing still rendering PageHeader and HeaderPill — then ` +
          `deleting them here is the other half of that change.)`,
      ).toBe(true);
    }
  });
});

describe("the components this folder retired", () => {
  /**
   * Named one by one rather than gated as a directory, because `ClientChart.tsx`
   * and `Messages.tsx` are also unimported today and are not this change's to
   * delete. A directory-wide rule would have been red the moment it was written,
   * and a test that starts red gets skipped, not fixed.
   */
  it.each([
    [
      "ProfileVisibility.tsx",
      "superseded by app/(dashboard)/tutor/settings/Visibility.tsx, which is built on the house " +
        "@/components/tutor primitives and calls the same setTutorHidden",
    ],
    [
      "LogoutButton.tsx",
      "the live one is admin/_components/LogoutButton.tsx; this copy was never imported, and two " +
        "components with one name is how the wrong one gets edited",
    ],
  ])("does not bring back %s", (file, why) => {
    expect(existsSync(path.join(DASHBOARD, file)), `${file} is back. It was deleted because it is ${why}.`).toBe(false);
  });
});

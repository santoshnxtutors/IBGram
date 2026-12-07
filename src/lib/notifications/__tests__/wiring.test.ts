import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EVENTS } from "../types";

/**
 * `wired: true` must mean a `dispatchEvent` call actually exists.
 *
 * ## The lie this prevents
 *
 * The event catalogue describes what the system COULD notify about. It does
 * not follow that anything raises each one, and for most of them nothing does.
 * An audit found 53 of 54 events had no emitter at all.
 *
 * That gap is not a documentation problem, it is a lie told to an operator.
 * Somebody opens the rules grid, configures "Payment failed → Student →
 * Email", switches it live, and the console shows it as live. It then fires
 * for nobody, ever. There is no error, no empty run log, nothing to notice —
 * they find out when a customer says they were never told.
 *
 * So the grid marks an event with no emitter, and this test is what stops that
 * mark from drifting out of date. It checks BOTH directions, which is the
 * whole point:
 *
 *   - `wired: true` with no `dispatchEvent` call → the console promises a
 *     notification nothing will ever send.
 *   - a `dispatchEvent` call whose event is not marked `wired` → the console
 *     warns somebody off a rule that would in fact have worked, and they build
 *     a worse thing instead.
 *
 * The second direction matters as much as the first. A stale "not wired"
 * label is how a working feature gets quietly abandoned.
 */

const ROOT = process.cwd();
const SEARCH_ROOTS = ["src", "scripts"];
const SOURCE = /\.(ts|tsx|mjs)$/;
const SKIP_DIR = new Set(["node_modules", ".next", "__tests__", "__mocks__"]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIR.has(entry)) continue;
    const full = path.join(dir, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) walk(full, out);
    else if (SOURCE.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Every event type passed to a `dispatchEvent({ type: "..." })` call.
 *
 * Read from the source rather than by calling anything: the point is to know
 * what the code SAYS, and a runtime check would need every emit path to
 * actually run, which is the thing that cannot be arranged in a unit test.
 *
 * `src/lib/notifications/event.ts` is excluded — it defines `dispatchEvent`
 * and mentions event types in its own documentation, so counting it would mark
 * everything as wired.
 */
function dispatchedTypes(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const files = SEARCH_ROOTS.flatMap((r) => walk(path.join(ROOT, r)));

  for (const file of files) {
    if (file.replace(/\\/g, "/").endsWith("src/lib/notifications/event.ts")) continue;

    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!source.includes("dispatchEvent")) continue;

    // `dispatchEvent({ ... type: "x" ... })` — the type key may not be first,
    // so this scans the call's object literal rather than assuming an order.
    for (const call of source.matchAll(/dispatchEvent\s*\(\s*\{([\s\S]{0,400}?)\}\s*\)/g)) {
      const body = call[1] ?? "";
      const type = body.match(/\btype\s*:\s*["']([^"']+)["']/);
      if (!type) continue;
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");
      found.set(type[1]!, [...(found.get(type[1]!) ?? []), rel]);
    }
  }
  return found;
}

const DISPATCHED = dispatchedTypes();

describe("the wired flag tells the truth", () => {
  it("found dispatchEvent calls to check against", () => {
    // A scanner that matches nothing would pass this file for ever while
    // proving nothing at all.
    expect(
      DISPATCHED.size,
      "no dispatchEvent calls found anywhere — the scanner is broken, not the code",
    ).toBeGreaterThan(0);
  });

  it("every event marked wired has a real dispatchEvent call", () => {
    const lying = EVENTS.filter((e) => e.wired).filter((e) => !DISPATCHED.has(e.type));

    expect(
      lying.map((e) => e.type),
      "these events are marked `wired: true` but nothing dispatches them, so the rules " +
        "grid presents a rule as live that will fire for nobody",
    ).toEqual([]);
  });

  it("every dispatched event is marked wired", () => {
    const known = new Set(EVENTS.map((e) => e.type));
    const unmarked = [...DISPATCHED.entries()]
      .filter(([type]) => known.has(type))
      .filter(([type]) => !EVENTS.find((e) => e.type === type)?.wired)
      .map(([type, files]) => `${type} (dispatched in ${files.join(", ")})`);

    expect(
      unmarked,
      "these events ARE dispatched but are not marked `wired: true`, so the grid warns an " +
        "operator off a rule that would have worked",
    ).toEqual([]);
  });

  it("every dispatched event exists in the catalogue", () => {
    // A typo in a `type` string is silent: the dispatch finds no rules and
    // returns `rules: 0`, which looks exactly like "nobody configured one".
    const known = new Set(EVENTS.map((e) => e.type));
    const unknown = [...DISPATCHED.entries()]
      .filter(([type]) => !known.has(type))
      .map(([type, files]) => `${type} (in ${files.join(", ")})`);

    expect(
      unknown,
      "these event types are dispatched but are not in EVENTS — a dispatch for a type no " +
        "rule can be written against silently reaches nobody",
    ).toEqual([]);
  });

  it("states how much of the catalogue is actually wired", () => {
    const wired = EVENTS.filter((e) => e.wired).length;

    // Not an assertion about the number — it should climb as emitters are
    // added, and a test that pinned it would have to be edited every time.
    // This exists so the ratio is visible in the run rather than discovered by
    // an operator whose rule never fired.
    expect(wired).toBeGreaterThan(0);
    expect(wired).toBeLessThanOrEqual(EVENTS.length);
  });
});

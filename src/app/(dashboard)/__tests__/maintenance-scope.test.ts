/**
 * What maintenance mode is allowed to take away.
 *
 * `/studio/[sessionId]` sits under the `(dashboard)` route group, so for a
 * while the maintenance switch replaced a live classroom with a panel reading
 * "Classes already in your calendar are unaffected" — and a student arriving
 * on a class link got that sentence instead of the lesson it was describing.
 *
 * Nothing about that was a type error, and no render test would have found it:
 * both halves worked exactly as written. These cases pin the one decision that
 * resolves it, and the slash handling that makes the decision match the path a
 * browser actually sends.
 */
import { describe, expect, it } from "vitest";

import { maintenanceApplies } from "../maintenance-scope";

describe("the classroom survives maintenance", () => {
  it("leaves a session route alone, with the trailing slash the app really sends", () => {
    // Trailing slashes are on in this app, so this is the realistic form; the
    // bare one is what a hand-typed URL or a test helper produces.
    expect(maintenanceApplies("/studio/ts_1/")).toBe(false);
    expect(maintenanceApplies("/studio/ts_1")).toBe(false);
  });

  it("leaves the bare /studio route alone too", () => {
    // There is no page there today, but the chrome exclusion in DashboardFrame
    // covers it, and two path rules that disagree is how this bug started.
    expect(maintenanceApplies("/studio/")).toBe(false);
    expect(maintenanceApplies("/studio")).toBe(false);
  });
});

describe("everything else still goes down", () => {
  it("replaces the surfaces whose work can wait", () => {
    // These are the pages maintenance is FOR: a booking, a profile or an
    // earnings table is still there when the window closes. Excluding the
    // classroom must not quietly exclude the rest.
    for (const path of [
      "/student/",
      "/student/schedule/",
      "/tutor/",
      "/tutor/earnings/",
      "/payment/",
    ]) {
      expect(maintenanceApplies(path)).toBe(true);
    }
  });

  it("does not spare a route that merely starts with the word studio", () => {
    // The exclusion is an exact match plus a slash-terminated prefix for this
    // reason: a prefix test on its own would hand a free pass to any future
    // sibling whose name happens to begin the same way.
    expect(maintenanceApplies("/studios/")).toBe(true);
    expect(maintenanceApplies("/studio-settings/")).toBe(true);
  });

  it("shows the notice rather than the page when the path is unreadable", () => {
    // usePathname has returned an empty string in the past during a client-side
    // transition. The safe side of that coin is the notice: a wrongly-shown
    // notice is a refresh away from correct, a wrongly-shown dashboard writes
    // to a database that is mid-migration.
    expect(maintenanceApplies("")).toBe(true);
    expect(maintenanceApplies("/")).toBe(true);
  });
});

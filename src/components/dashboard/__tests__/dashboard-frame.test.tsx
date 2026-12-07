import { readdirSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DashboardFrame } from "../DashboardFrame";

/**
 * Which shell a `(dashboard)` route gets.
 *
 * The frame used to end in a third, legacy shell "for the routes that belong
 * to neither surface", defended by a comment naming `/payment` and
 * `/checkout`. Neither had been in the route group for a long time, so the
 * branch rendered on no route and kept a retired five-item student nav alive
 * with it. Nothing noticed, because the only thing standing behind the claim
 * was the comment.
 *
 * The choice is now exhaustive over the folders the group actually holds, so
 * that claim is what the first case pins: a new folder under `(dashboard)`
 * fails here until someone gives it a branch, instead of quietly inheriting
 * the student rail from the last one.
 */

const nav = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

// The real shells pull in the session, the unread stream and every nav icon.
// Which one was chosen is the only question this file asks.
vi.mock("@/components/tutor/shell", () => ({
  TutorShell: ({ children }: { children: ReactNode }) => <div data-shell="tutor">{children}</div>,
}));
vi.mock("@/components/student/shell", () => ({
  StudentShell: ({ children }: { children: ReactNode }) => <div data-shell="student">{children}</div>,
}));

const GROUP = path.join(__dirname, "..", "..", "..", "app", "(dashboard)");

function shellFor(route: string): string {
  nav.pathname = route;
  const { container } = render(<DashboardFrame name="Asha">page</DashboardFrame>);
  const shell = container.querySelector("[data-shell]")?.getAttribute("data-shell");
  return shell ? `the ${shell} shell` : "no shell";
}

describe("DashboardFrame", () => {
  it("knows every route folder the group holds", () => {
    // `_`-prefixed folders are private in the App Router — it is how
    // `__tests__` sits in the group without becoming a route — so they are
    // the only ones skipped.
    const folders = readdirSync(GROUP, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
      .map((entry) => entry.name)
      .sort();

    expect(
      folders,
      "(dashboard) has a route folder DashboardFrame has no branch for, so it is getting the student " +
        "shell by default. Decide its shell in DashboardFrame.tsx, then add it to this list.",
    ).toEqual(["parent", "student", "studio", "tutor"]);
  });

  it.each([
    // The classroom gets no rail: one route serves both roles, and the width
    // belongs to the video and the board.
    ["/studio/ts_1/", "no shell"],
    ["/studio", "no shell"],
    // Trailing slashes are on in this app, so the slashed form is what a
    // browser sends and the bare one is a hand-typed URL. Both must agree.
    ["/tutor/", "the tutor shell"],
    ["/tutor/settings/", "the tutor shell"],
    ["/student", "the student shell"],
    ["/student/account/", "the student shell"],
    // A parent is a family account: same rail, their own portal page.
    ["/parent/", "the student shell"],
  ])("gives %s %s", (route, expected) => {
    expect(shellFor(route)).toBe(expected);
  });
});

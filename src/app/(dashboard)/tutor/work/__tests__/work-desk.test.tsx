import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import type { DemoAsk, DemoCard } from "../WorkDesk";

/**
 * The demo rows, read as TEXT.
 *
 * The subject and "with <student>" were flex items with only `gap-x-2` between
 * them: spaced on screen, "Chemistry SLwith Aarav Sandbox" in the row's text.
 * The e2e row locator `/\bwith \S/` reads that text, so it found no row under a
 * queue whose heading and tab both said two families were waiting. These fail
 * if the spaces are dropped again.
 *
 * The actions are mocked: they reach Prisma, and nothing here presses a button.
 */
vi.mock("../../_lib/t2-actions", () => ({
  answerDemoAction: vi.fn(),
  scheduleDemoAskAction: vi.fn(),
  setDutyAction: vi.fn(),
}));

const { DemoAsks, DemoQueue } = await import("../WorkDesk");

const demo: DemoCard = {
  id: "b-1",
  subject: "Chemistry SL",
  scheduledAt: "2026-12-05T10:00:00.000Z",
  studentName: "Aarav Sandbox",
  notes: null,
  askedAgo: "1h ago",
  stale: false,
};

const ask: DemoAsk = {
  id: "r-1",
  subject: "Chemistry SL",
  preferredAt: "2026-12-02T10:00:00.000Z",
  studentName: "Aarav Sandbox",
  notes: null,
  askedAgo: "1h ago",
  stale: false,
};

/** The one row's `textContent` — no layout, which is exactly what the e2e locator matches against. */
function rowText(container: HTMLElement): string {
  const rows = container.querySelectorAll("li");
  expect(rows).toHaveLength(1);
  return rows[0]!.textContent ?? "";
}

describe("a demo row names the student in its text, not only on screen", () => {
  it("in the booked queue", () => {
    const { container } = render(<DemoQueue demos={[demo]} />);
    const text = rowText(container);

    expect(text).toMatch(/Chemistry SL with Aarav Sandbox/);
    expect(text).toMatch(/\bwith \S/);
    // The time ran into the words after it the same way: "in 5d· asked".
    expect(text).toMatch(/\S · asked 1h ago/);
  });

  it("in the asks that never became bookings", () => {
    const { container } = render(<DemoAsks asks={[ask]} />);
    const text = rowText(container);

    expect(text).toMatch(/Chemistry SL with Aarav Sandbox/);
    expect(text).toMatch(/\bwith \S/);
    expect(text).toMatch(/They asked for \S/);
    expect(text).toMatch(/\S · 1h ago/);
  });
});

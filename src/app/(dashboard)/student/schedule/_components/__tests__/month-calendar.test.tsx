import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("child=kid&rate=x") }));

const { MonthCalendar } = await import("../MonthCalendar");

/**
 * The month view's own behaviour, above what `month.test.ts` pins about the
 * grid: it opens on the viewer's today, picking a day lists that day, and
 * moving the month moves the selection with it — so the list under the grid
 * never describes a day that has scrolled off screen.
 */

const DUBAI = "Asia/Dubai";
// 10:00 on Wednesday 4 March in Dubai.
const NOW = Date.parse("2026-03-04T06:00:00.000Z");

const at = (id: string, iso: string) => ({ id, scheduledAt: new Date(iso) }) as StudentClass;

const CLASSES = [at("today", "2026-03-04T12:00:00.000Z"), at("thursday", "2026-03-05T12:00:00.000Z")];

const listed = (rows: StudentClass[]) => (
  <ul aria-label="day">
    {rows.map((row) => (
      <li key={row.id}>{row.id}</li>
    ))}
  </ul>
);

afterEach(cleanup);

describe("MonthCalendar", () => {
  it("opens on the viewer's today, listing that day's classes", () => {
    render(<MonthCalendar classes={CLASSES} now={NOW} zone={DUBAI} renderDay={listed} />);

    expect(screen.getByText("March 2026")).toBeTruthy();
    expect(screen.getByText("Wednesday 4 March · Today")).toBeTruthy();
    expect(screen.getByRole("list", { name: "day" }).textContent).toBe("today");
  });

  it("lists the day that is picked", () => {
    render(<MonthCalendar classes={CLASSES} now={NOW} zone={DUBAI} renderDay={listed} />);

    fireEvent.click(screen.getByRole("button", { name: "Thursday 5 March: 1 class" }));

    expect(screen.getByRole("list", { name: "day" }).textContent).toBe("thursday");
  });

  it("pages by ?month=, and opens a paged month on its first day", () => {
    render(<MonthCalendar classes={CLASSES} now={NOW} zone={DUBAI} renderDay={listed} />);
    // Links, so the server reads that month's classes; the current query is kept.
    expect(screen.getByRole("link", { name: "Next month" }).getAttribute("href")).toBe("?child=kid&month=2026-04");
    expect(screen.getByRole("link", { name: "Previous month" }).getAttribute("href")).toBe("?child=kid&month=2026-02");
    cleanup();

    render(<MonthCalendar classes={CLASSES} now={NOW} zone={DUBAI} renderDay={listed} month="2026-04" />);
    expect(screen.getByText("April 2026")).toBeTruthy();
    expect(screen.getByText("Wednesday 1 April")).toBeTruthy();
    expect(screen.getByText("No classes on this day.")).toBeTruthy();
  });
});

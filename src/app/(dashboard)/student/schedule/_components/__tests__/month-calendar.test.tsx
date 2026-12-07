import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

import { MonthCalendar } from "../MonthCalendar";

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

  it("moves the selection with the month, so nothing off screen is described", () => {
    render(<MonthCalendar classes={CLASSES} now={NOW} zone={DUBAI} renderDay={listed} />);

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));

    expect(screen.getByText("April 2026")).toBeTruthy();
    expect(screen.getByText("Wednesday 1 April")).toBeTruthy();
    expect(screen.getByText("No classes on this day.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    // Back on the current month, the selection is today again.
    expect(screen.getByText("Wednesday 4 March · Today")).toBeTruthy();
  });
});

import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { theirTime } from "@/app/(dashboard)/tutor/_lib/t3-rules";

import { TodayColumn, classAction, JOIN_WINDOW_MS, type TodayClass } from "../today-column";

const MINUTE = 60_000;
const START = Date.parse("2026-11-12T16:30:00.000Z");

const klass = (over: Partial<TodayClass> = {}): TodayClass => ({
  id: "c1",
  startsAt: new Date(START).toISOString(),
  durationMins: 60,
  studentName: "Aarav Mehta",
  subject: "Physics HL",
  mode: "online",
  ...over,
});

const END = START + 60 * MINUTE;

describe("classAction — the action follows the clock", () => {
  it("offers nothing to click before the join window opens", () => {
    expect(classAction(klass(), START - JOIN_WINDOW_MS - MINUTE)).toBe("scheduled");
  });

  it("opens Join exactly at T-10m and keeps it open until the class ends", () => {
    expect(classAction(klass(), START - JOIN_WINDOW_MS)).toBe("join");
    expect(classAction(klass(), START)).toBe("join");
    expect(classAction(klass(), END - MINUTE)).toBe("join");
  });

  it("turns over to Mark attendance the moment the class ends", () => {
    expect(classAction(klass(), END)).toBe("attendance");
    expect(classAction(klass(), END + 2 * 60 * MINUTE)).toBe("attendance");
  });

  it("turns over to Write note once attendance is marked", () => {
    expect(classAction(klass({ attendanceMarked: true }), END + MINUTE)).toBe("note");
  });

  it("is done once the note is written, and stays done", () => {
    expect(classAction(klass({ attendanceMarked: true, noteWritten: true }), END + MINUTE)).toBe("done");
    // A flag records what happened; the clock only predicts it. Even before
    // the class ends, a written note wins.
    expect(classAction(klass({ attendanceMarked: true, noteWritten: true }), START - MINUTE)).toBe("done");
  });

  it("never offers Join for a cancelled class", () => {
    expect(classAction(klass({ cancelled: true }), START)).toBe("cancelled");
  });

  it("falls back to scheduled rather than throwing on an unreadable time", () => {
    expect(classAction(klass({ startsAt: "not a date", endsAt: null }), START)).toBe("scheduled");
  });

  it("uses endsAt over durationMins when both are present", () => {
    const long = klass({ endsAt: new Date(START + 90 * MINUTE).toISOString(), durationMins: 60 });
    expect(classAction(long, START + 70 * MINUTE)).toBe("join");
    expect(classAction(long, START + 90 * MINUTE)).toBe("attendance");
  });
});

describe("late start", () => {
  it("turns Join into a danger nudge once the class has started and the tutor is not in", () => {
    expect(classAction(klass({ tutorJoinedAt: null }), START - MINUTE)).toBe("join");
    expect(classAction(klass({ tutorJoinedAt: null }), START + 6 * MINUTE)).toBe("late");
    expect(classAction(klass({ tutorJoinedAt: null }), END)).toBe("attendance");
  });

  it("stays plain Join when the tutor has joined, or presence is unknown", () => {
    expect(classAction(klass({ tutorJoinedAt: new Date(START).toISOString() }), START + 6 * MINUTE)).toBe("join");
    expect(classAction(klass(), START + 6 * MINUTE)).toBe("join");
  });

  it("says how late, and links to the classroom", () => {
    render(<TodayColumn classes={[klass({ tutorJoinedAt: null })]} now={START + 7 * MINUTE} />);
    const link = screen.getByRole("link", { name: "Join now - started 7m ago" });
    expect(link.getAttribute("href")).toMatch(/^\/studio\/c1\/?$/);
  });
});

describe("TodayColumn", () => {
  it("renders one row per class, in time order, each with its own action", () => {
    // Inside the join window for the 16:30, after the 11:30, before the 18:30.
    const now = START - 5 * MINUTE;
    render(
      <TodayColumn
        now={now}
        classes={[
          klass({ id: "late", startsAt: new Date(START + 2 * 60 * MINUTE).toISOString(), studentName: "Diya Sharma" }),
          klass({ id: "early", startsAt: new Date(START - 5 * 60 * MINUTE).toISOString(), attendanceMarked: true, noteWritten: true }),
          klass({ id: "next", joinUrl: "https://meet.example/abc" }),
        ]}
      />,
    );

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    // Time order, not the order they arrived in.
    expect(within(rows[0]).getByText("Done")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("link", { name: "Join" })).toHaveAttribute("href", "https://meet.example/abc");
    expect(within(rows[2]).getByText("Diya Sharma")).toBeInTheDocument();
  });

  it("moves a row's action forward when only the clock has changed", () => {
    const one = [klass({ joinUrl: "https://meet.example/abc" })];

    const before = render(<TodayColumn now={START - 30 * MINUTE} classes={one} />);
    expect(screen.queryByRole("link", { name: "Join" })).toBeNull();
    before.unmount();

    const during = render(<TodayColumn now={START - JOIN_WINDOW_MS} classes={one} />);
    expect(screen.getByRole("link", { name: "Join" })).toBeInTheDocument();
    during.unmount();

    render(<TodayColumn now={END + MINUTE} classes={one} />);
    expect(screen.getByRole("link", { name: "Mark attendance" })).toBeInTheDocument();
  });

  it("renders the work supply when today is empty, not a blank", () => {
    render(<TodayColumn now={START} classes={[]} />);

    expect(screen.getByText("No classes today")).toBeInTheDocument();
    // The point of the state: it tells a tutor with a free day how to fill it.
    // The requests feed, not the timetable it used to point at (gap 122).
    expect(screen.getByRole("link", { name: /open requests/i })).toHaveAttribute("href", "/tutor/requests");
    expect(screen.getByRole("link", { name: /profile/i })).toHaveAttribute("href", "/tutor/profile");
    // And how to book one with a student they already have.
    expect(screen.getByRole("link", { name: /schedule a class/i })).toHaveAttribute("href", "/tutor/schedule?book=open#schedule-class");
  });

  it("puts one class on the tutor's clock and the student's at once", () => {
    // 10:00 UTC on 30 March 2026: 15:30 in Kolkata, 11:00 in London (BST began
    // the day before). The student's line is worded server-side by `theirTime`.
    const at = "2026-03-30T10:00:00.000Z";
    const line = theirTime(new Date(at), new Date(Date.parse(at) + 60 * MINUTE), "Asia/Kolkata", "Europe/London");
    render(
      <TodayColumn
        now={Date.parse(at) - 3 * 60 * MINUTE}
        zone="Asia/Kolkata"
        classes={[klass({ startsAt: at, theirTime: line })]}
      />,
    );

    expect(screen.getByText("15:30")).toBeInTheDocument();
    expect(screen.getByText("Their time 11:00–12:00 · London")).toBeInTheDocument();
  });

  it("shows a skeleton of the real rows while loading, not a spinner", () => {
    const { container } = render(<TodayColumn classes={[]} now={START} loading />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(1);
  });
});

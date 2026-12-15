import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttendanceRecord } from "@/lib/student/attendance";
import type { StudentClass } from "@/lib/student/classes-loader";
import type { MyHomework } from "@/lib/tutor/homework";

/**
 * What docs/designstudent.md §7 and decision W3 added to the Classes board:
 *
 *   - Home's Reschedule / "Can't make it" link here as `?class=<id>&do=...`
 *     and open that class's sheet once, or scroll to the row when it cannot;
 *     either way the two params are dropped so a refresh does not repeat it;
 *   - on a phone the two live behind a "⋯", one set of buttons either way;
 *   - homework groups by the viewer's calendar week, not a rolling 7 days;
 *   - each marked attendance cell says its day and word to a screen reader.
 */

const calls = vi.hoisted(() => ({ loadHomework: vi.fn(), loadSlots: vi.fn() }));

vi.mock("../homework-actions", () => ({
  loadMyHomeworkAction: calls.loadHomework,
  handInHomeworkAction: vi.fn(),
}));
vi.mock("../../actions", () => ({
  setHomeworkDoneAction: vi.fn(),
  reportNobodyJoinedAction: vi.fn(),
  cancelClassAction: vi.fn(),
  requestRescheduleAction: vi.fn(),
  rescheduleClassAction: vi.fn(),
  loadRescheduleSlotsAction: calls.loadSlots,
}));
// One object, as Next's own router is: a new one per render would re-run the effect that depends on it.
vi.mock("next/navigation", () => {
  const router = { refresh: vi.fn() };
  return { useRouter: () => router };
});
vi.mock("@/app/(dashboard)/studio/[sessionId]/still-actions", () => ({ loadBoardStillAction: vi.fn() }));
vi.mock("@/lib/student/timezone", async (original) => ({
  ...(await original<typeof import("@/lib/student/timezone")>()),
  viewerTimeZone: () => "Asia/Dubai",
}));

const { ClassesBoard } = await import("../ClassesBoard");

/** Monday 30 November 2026, noon in Dubai. */
const NOW = Date.parse("2026-11-30T08:00:00.000Z");

const klass = (over: Partial<StudentClass> = {}): StudentClass => ({
  id: "ts_up",
  kind: "session",
  studioSessionId: "ts_up",
  subject: "Physics HL",
  tutorName: "Priya Menon",
  tutorPhotoUrl: null,
  tutorSlug: "priya-menon",
  scheduledAt: new Date("2026-12-02T10:00:00.000Z"),
  durationMinutes: 60,
  status: "scheduled",
  mode: "online",
  meetLink: null,
  startedAt: null,
  tutorJoinedAt: null,
  hasStudioRoom: true,
  attendance: null,
  topicsCovered: null,
  homework: null,
  lessonNoteId: null,
  noteWithheld: false,
  homeworkDoneAt: null,
  reviewed: true,
  sessionValue: "800.00",
  currency: "INR",
  packageId: null,
  cancellationFee: null,
  cancellationNote: null,
  ...over,
});

/** A finished class with homework set, as the homework list reads it. */
const finished = (over: Partial<StudentClass>) =>
  klass({ status: "completed", attendance: "present", scheduledAt: new Date("2026-11-25T10:00:00.000Z"), ...over });

function board({
  classes = [klass()],
  arrival = null as { classId: string; action: "reschedule" | "cancel" | null } | null,
  attendance = [] as AttendanceRecord[],
} = {}) {
  const props = {
    classes,
    attendance,
    homeworkDoubts: [],
    migrated: true,
    policy: { freeHours: 24, lateFeePercent: 50, consumesSession: true },
    serverNow: NOW,
    rateId: null,
    arrival,
  };
  const view = render(<ClassesBoard {...props} />);
  return { ...view, again: () => view.rerender(<ClassesBoard {...props} />) };
}

const scrolledTo: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  // Only `Date` is faked: the sheet quotes its fee from `Date.now()`, and it
  // must agree with the board's clock. Timers stay real, so waits still work.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  calls.loadHomework.mockResolvedValue({ ok: true, rows: [] });
  calls.loadSlots.mockResolvedValue({ ok: true, slots: [] });
  scrolledTo.length = 0;
  // jsdom has no scrolling.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this.id);
  };
  window.history.replaceState(null, "", "/student/schedule/?class=ts_up&do=cancel&rate=ts_9");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("arriving from Home (W3)", () => {
  it.each([
    ["cancel", "Cancel this class"],
    ["reschedule", "Move this class"],
  ] as const)("opens the %s sheet for that class once, and drops the two params", async (action, title) => {
    const { again } = board({ arrival: { classId: "ts_up", action } });

    expect(await screen.findByRole("dialog", { name: title })).toBeTruthy();
    // `?rate=` is somebody else's, and stays.
    await waitFor(() => expect(window.location.search).toBe("?rate=ts_9"));
    expect(scrolledTo).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Keep the class" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A refresh of the page's data re-renders the board; it must not reopen.
    again();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("scrolls to a class that has already finished, and opens nothing", async () => {
    board({ classes: [finished({ id: "ts_done", studioSessionId: "ts_done" })], arrival: { classId: "ts_done", action: "cancel" } });

    await waitFor(() => expect(scrolledTo).toEqual(["class-ts_done"]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.search).toBe("?rate=ts_9");
  });

  it("does nothing but tidy the address for a class that is not on the page", async () => {
    board({ arrival: { classId: "ts_someone_else", action: "cancel" } });

    await waitFor(() => expect(window.location.search).toBe("?rate=ts_9"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(scrolledTo).toEqual([]);
  });
});

describe("an upcoming row", () => {
  it("keeps Reschedule and Can't make it behind one control on a phone", async () => {
    window.history.replaceState(null, "", "/student/schedule/");
    board();

    const more = await screen.findByRole("button", { name: /^Reschedule or cancel Physics HL, Wed 2 Dec at/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    const menu = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(within(menu).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Reschedule",
      "Can’t make it",
    ]);

    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(menu).getByRole("button", { name: "Reschedule" }));
    expect(await screen.findByRole("dialog", { name: "Move this class" })).toBeTruthy();
    // Picking one folds the menu away behind its sheet.
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("homework groups", () => {
  const due = (sessionId: string, at: string): MyHomework => ({
    id: `hw_${sessionId}`,
    sessionId,
    dueAt: new Date(at),
    files: [],
    submission: null,
  });
  const groupOf = (name: string) => screen.getByRole("heading", { level: 3, name: new RegExp(`^${name}`) }).parentElement!;

  it("puts next Monday under Later, though it is less than seven days away", async () => {
    calls.loadHomework.mockResolvedValue({
      ok: true,
      rows: [due("ts_fri", "2026-12-04T14:00:00.000Z"), due("ts_mon", "2026-12-07T06:00:00.000Z")],
    });
    board({
      classes: [
        finished({ id: "ts_fri", homework: "Read chapter 3.", lessonNoteId: "ln_fri" }),
        finished({ id: "ts_mon", homework: "Paper 1 practice.", lessonNoteId: "ln_mon" }),
      ],
    });

    await screen.findByRole("heading", { level: 3, name: /^This week/ });
    expect(within(groupOf("This week")).getByText("Read chapter 3.")).toBeTruthy();
    expect(within(groupOf("Later")).getByText("Paper 1 practice.")).toBeTruthy();
  });

  it("offers the timetable when there is none, even with nothing booked", async () => {
    board({ classes: [] });

    const open = await screen.findByRole("link", { name: "Open timetable" });
    expect(open.getAttribute("href")).toBe("#upcoming");
  });
});

describe("the attendance grid", () => {
  it("says each marked day and its word, for a reader who cannot see the colour", async () => {
    board({
      classes: [finished({ id: "ts_1" })],
      attendance: [
        {
          sessionId: "ts_1",
          subject: "Physics HL",
          scheduledAt: new Date("2026-11-25T10:00:00.000Z"),
          status: "present",
          markedAt: new Date("2026-11-25T11:00:00.000Z"),
        },
      ],
    });

    const cell = await screen.findByText("Wednesday 25 November: present");
    expect(cell.className).toContain("sr-only");
    expect(cell.parentElement?.getAttribute("title")).toBe("Wednesday 25 November: present");
  });
});

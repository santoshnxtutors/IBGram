import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

/**
 * "Your tutor has not joined", on a Classes page that was already open.
 *
 * Who had joined is read with the rows, and the prompt is decided five minutes
 * in. A page read before then went by its old rows for the rest of the class:
 * a tutor with only the class page open hid the prompt, and one who went in
 * after the read was called absent. Now the rows are read again.
 */

const nav = vi.hoisted(() => {
  const refresh = vi.fn();
  // One object, as Next's own router is: a new one per render would re-run the effect that depends on it.
  return { refresh, router: { refresh } };
});

vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
vi.mock("../homework-actions", () => ({
  loadMyHomeworkAction: async () => ({ ok: true, rows: [] }),
  handInHomeworkAction: vi.fn(),
}));
vi.mock("../../actions", () => ({
  setHomeworkDoneAction: vi.fn(),
  reportNobodyJoinedAction: vi.fn(),
  cancelClassAction: vi.fn(),
  requestRescheduleAction: vi.fn(),
  rescheduleClassAction: vi.fn(),
  loadRescheduleSlotsAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/studio/[sessionId]/still-actions", () => ({ loadBoardStillAction: vi.fn() }));
vi.mock("@/lib/student/timezone", async (original) => ({
  ...(await original<typeof import("@/lib/student/timezone")>()),
  viewerTimeZone: () => "Asia/Dubai",
}));

const { ClassesBoard } = await import("../ClassesBoard");

const MIN = 60_000;
const START = Date.parse("2026-11-30T10:00:00.000Z");
/** Opening the class page stamps the class as started and the tutor's seat as joined, before "Go in". */
const PAGE_OPEN = { startedAt: new Date(START - 8 * MIN), tutorJoinedAt: new Date(START - 8 * MIN) };
const PROMPT = /Your tutor has not joined the classroom/;

/** A Studio class at START, as the loader hands it over with nobody in the room. */
const klass = (over: Partial<StudentClass> = {}): StudentClass => ({
  id: "ts_1",
  kind: "session",
  studioSessionId: "ts_1",
  subject: "Physics HL",
  tutorName: "Priya Menon",
  tutorPhotoUrl: null,
  tutorSlug: "priya-menon",
  scheduledAt: new Date(START),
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

/** A moment for whatever has resolved to land. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Minutes passing one at a time, so the board draws on each tick of its clock as it does in a browser. */
async function minutes(count: number) {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN);
    });
  }
}

/** The page as the server read it at `minute` of the class, and `read` for what a later read sends. */
async function page(minute: number, over: Partial<StudentClass> = {}) {
  const sent = (at: number, row: Partial<StudentClass>) => (
    <ClassesBoard
      classes={[klass(row)]}
      attendance={[]}
      homeworkDoubts={[]}
      migrated
      policy={{ freeHours: 24, lateFeePercent: 50, consumesSession: true }}
      serverNow={at}
      rateId={null}
    />
  );
  vi.setSystemTime(START + minute * MIN);
  const view = render(sent(START + minute * MIN, over));
  await settle();
  return {
    /** The server's clock at that read; a moment after this tab's tick unless said otherwise. */
    read: (row: Partial<StudentClass> = {}, at = Date.now() + 300) => view.rerender(sent(at, row)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  nav.refresh.mockClear();
});

describe("a Classes page left open while a class reaches minute five", () => {
  it("reads the classes again then, and shows the prompt a tutor with only the class page open had hidden", async () => {
    const open = await page(2, PAGE_OPEN);
    await minutes(2);
    expect(nav.refresh).not.toHaveBeenCalled();

    await minutes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(PROMPT)).toBeNull();

    // Read inside the minutes the prompt covers, the loader asks LiveKit: nobody has been in.
    open.read();
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("says nothing about a tutor who went in after the page was read", async () => {
    // Read at minute two, before the tutor had opened anything.
    const open = await page(2);
    await minutes(3);

    // Those rows were never asked who is in the room, so they are not believed.
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(nav.refresh).toHaveBeenCalledTimes(1);

    // Read again, LiveKit has had the tutor in since the start: the loader leaves the stamps on.
    open.read(PAGE_OPEN);
    expect(screen.queryByText(PROMPT)).toBeNull();
    await minutes(10);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next tick when the server had not reached minute five", async () => {
    // This device's clock runs ahead of the server's.
    const open = await page(2, PAGE_OPEN);
    await minutes(3);
    open.read(PAGE_OPEN, START + 5 * MIN - 10_000);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(nav.refresh).toHaveBeenCalledTimes(1);

    await minutes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(2);
  });

  it("leaves a tab nobody is looking at alone, and asks on the first tick after it is looked at", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await page(2, PAGE_OPEN);
    await minutes(6);
    expect(nav.refresh).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    await minutes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("a Classes page with the prompt up", () => {
  it("does not read again on arrival, then reads each minute until the tutor is in", async () => {
    const open = await page(7);
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(nav.refresh).not.toHaveBeenCalled();

    await minutes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    open.read();
    expect(screen.getByText(PROMPT)).toBeTruthy();
    await minutes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(2);

    // LiveKit has had the tutor in since the start, so the loader hands the stamps back.
    open.read(PAGE_OPEN);
    expect(screen.queryByText(PROMPT)).toBeNull();
    await minutes(10);
    expect(nav.refresh).toHaveBeenCalledTimes(2);
  });

  it("reads nothing again for a class on an outside meeting link, which no read can say more about", async () => {
    await page(2, { studioSessionId: null, hasStudioRoom: false, meetLink: "https://meet.example/abc" });
    await minutes(10);

    expect(screen.getByText(/We cannot see who is in the meeting/)).toBeTruthy();
    expect(nav.refresh).not.toHaveBeenCalled();
  });
});

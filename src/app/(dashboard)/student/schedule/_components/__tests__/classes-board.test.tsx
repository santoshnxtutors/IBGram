import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancellationOutcome } from "@/lib/student/cancellation";
import type { StudentClass, StudentHomeworkDoubt } from "@/lib/student/classes-loader";
import type { MyHomework } from "@/lib/tutor/homework";

/**
 * The homework list on Classes — studentplan S2: "due date, attachments, Mark
 * done; overdue carries an orange spine", and §5.7.7: "a doubt pinned in
 * class lands in the student's homework list with the board snapshot
 * attached".
 *
 * What is pinned is what the student is TOLD, because each of these used to
 * be told wrong or not at all:
 *
 *   - the board behind a pinned doubt sits under the homework it became, and
 *     nothing tested that mount until now;
 *   - "overdue" comes from the date the tutor set, and homework with no date
 *     is never overdue — the old list put the next class in the subject in
 *     as a due date nobody had set;
 *   - handed-in work is settled, and a failed load says so rather than
 *     quietly dropping every due date.
 */

const calls = vi.hoisted(() => ({
  loadHomework: vi.fn(),
  handIn: vi.fn(),
  setDone: vi.fn(),
  loadStill: vi.fn(),
}));

vi.mock("../homework-actions", () => ({
  loadMyHomeworkAction: calls.loadHomework,
  handInHomeworkAction: calls.handIn,
}));
vi.mock("../../actions", () => ({
  setHomeworkDoneAction: calls.setDone,
  reportNobodyJoinedAction: vi.fn(),
  cancelClassAction: vi.fn(),
  requestRescheduleAction: vi.fn(),
}));
// One object, as Next's own router is: a new one per render would re-run the effect that depends on it.
vi.mock("next/navigation", () => {
  const router = { refresh: vi.fn() };
  return { useRouter: () => router };
});
vi.mock("@/app/(dashboard)/studio/[sessionId]/still-actions", () => ({ loadBoardStillAction: calls.loadStill }));
// A fixed zone, so the test reads the same on a laptop in Delhi and in CI.
vi.mock("@/lib/student/timezone", async (original) => ({
  ...(await original<typeof import("@/lib/student/timezone")>()),
  viewerTimeZone: () => "Asia/Dubai",
}));

const { ClassesBoard } = await import("../ClassesBoard");

const NOW = Date.parse("2026-11-30T08:00:00.000Z");

const klass = (over: Partial<StudentClass> = {}): StudentClass => ({
  id: "ts_1",
  kind: "session",
  studioSessionId: "ts_1",
  subject: "Physics HL",
  tutorName: "Priya Menon",
  tutorPhotoUrl: null,
  tutorSlug: "priya-menon",
  scheduledAt: new Date("2026-11-25T10:00:00.000Z"),
  durationMinutes: 60,
  status: "completed",
  mode: "online",
  meetLink: null,
  startedAt: null,
  tutorJoinedAt: null,
  hasStudioRoom: true,
  attendance: "present",
  topicsCovered: "Projectile motion",
  homework: "Paper 2, questions 4 to 7.",
  lessonNoteId: "ln_1",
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

const tracked = (over: Partial<MyHomework> = {}): MyHomework => ({
  id: "hw_1",
  sessionId: "ts_1",
  // Friday's deadline, three days before NOW.
  dueAt: new Date("2026-11-27T18:29:00.000Z"),
  files: [],
  submission: null,
  ...over,
});

const doubt: StudentHomeworkDoubt = {
  id: "pin_1",
  text: "why the sign flips",
  at: new Date("2026-11-25T10:20:00.000Z"),
  boardSnapshotId: "snap_1",
  line: "• why the sign flips",
  sessionId: "ts_doubt",
};

function board({
  classes = [klass()],
  homeworkDoubts = [] as StudentHomeworkDoubt[],
}: { classes?: StudentClass[]; homeworkDoubts?: StudentHomeworkDoubt[] } = {}) {
  return render(
    <ClassesBoard
      classes={classes}
      attendance={[]}
      homeworkDoubts={homeworkDoubts}
      migrated
      policy={{ freeHours: 24, lateFeePercent: 50, consumesSession: true }}
      serverNow={NOW}
      rateId={null}
    />,
  );
}

/** The homework row's own spine: the nearest marked ancestor of its title. */
const spineOf = (title: RegExp) => screen.getByText(title).closest("[data-state]")?.getAttribute("data-state");

beforeEach(() => {
  vi.clearAllMocks();
  calls.loadHomework.mockResolvedValue({ ok: true, rows: [] });
  calls.loadStill.mockResolvedValue({ ok: true, elements: [] });
});
afterEach(cleanup);

describe("ClassesBoard homework", () => {
  it("puts the board behind a pinned doubt under the homework it became", async () => {
    // Two homework rows, one with a doubt in it: the board must land under
    // that one, not under whichever row happens to render first.
    board({
      classes: [
        klass({ id: "ts_doubt", homework: "From the doubt you pinned in class:\n• why the sign flips", lessonNoteId: "ln_d" }),
        klass({ id: "ts_plain", homework: "Read chapter 3.", lessonNoteId: "ln_p", scheduledAt: new Date("2026-11-20T10:00:00.000Z") }),
      ],
      homeworkDoubts: [doubt],
    });

    const open = await screen.findByRole("button", { name: "Show the board" });
    const row = open.closest("li")!;
    expect(within(row).getByText(/From the doubt you pinned in class/)).toBeTruthy();
    expect(within(row).queryByText("Read chapter 3.")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Show the board" })).toHaveLength(1);
    // Excalidraw's menu buttons have no `type`: inside a form, each one submits it.
    expect(open.closest("form")).toBeNull();

    // Fetched on demand, through the action that checks the viewer against the class.
    expect(calls.loadStill).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(await within(row).findByText("The board was blank when this was saved.")).toBeTruthy();
    expect(calls.loadStill).toHaveBeenCalledWith({ sessionId: "ts_doubt", snapshotId: "snap_1" });
  });

  it("gives homework past the tutor's due date the orange spine, with the word beside it", async () => {
    calls.loadHomework.mockResolvedValue({ ok: true, rows: [tracked()] });
    board();

    const overdue = await screen.findByText(/^Overdue · was due/);
    expect(spineOf(/Paper 2, questions 4 to 7/)).toBe("attention");
    // The spine is the orange FILL; the words are in the text-safe warning colour.
    expect(overdue.getAttribute("style")).toContain("--ac-warn");
    expect(overdue.getAttribute("style")).not.toContain("--ac-orange-500");
  });

  it("never invents a due date the tutor did not set", async () => {
    // A later Physics class exists. The old list would have called that the
    // due date and, three days after it, overdue.
    const later = klass({ id: "ts_next", homework: null, lessonNoteId: null, scheduledAt: new Date("2026-11-28T10:00:00.000Z") });
    calls.loadHomework.mockResolvedValue({ ok: true, rows: [tracked({ dueAt: null })] });
    board({ classes: [klass(), later] });

    await screen.findByText(/A due date is the one your tutor set/);
    expect(spineOf(/Paper 2, questions 4 to 7/)).toBe("active");
    expect(screen.queryByText(/^Due |^Overdue/)).toBeNull();
    expect(screen.queryByText(/no deadline of its own/)).toBeNull();
  });

  it("settles homework that was handed in, and says it is waiting for a mark", async () => {
    calls.loadHomework.mockResolvedValue({
      ok: true,
      rows: [
        tracked({
          submission: {
            body: "Worked answers attached.",
            files: [],
            submittedAt: new Date("2026-11-27T12:00:00.000Z"),
            mark: null,
            feedback: null,
            reviewedAt: null,
          },
        }),
      ],
    });
    board();

    expect(await screen.findByText("Waiting for your tutor's mark")).toBeTruthy();
    expect(spineOf(/Paper 2, questions 4 to 7/)).toBe("done");
    // The hand-in is what settled it, so there is no second "done" switch to contradict it.
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
  });

  it("hands work in and reads the list again, so the row changes without a reload", async () => {
    calls.loadHomework.mockResolvedValue({ ok: true, rows: [tracked()] });
    calls.handIn.mockResolvedValue({ ok: true, message: "Handed in. Your tutor has been told." });
    board();

    fireEvent.click(await screen.findByRole("button", { name: "Hand it in" }));
    fireEvent.change(screen.getByLabelText(/Your answer/), { target: { value: "Q4: 12.5 m/s" } });
    fireEvent.click(screen.getByRole("button", { name: "Hand it in" }));

    await waitFor(() => expect(calls.handIn).toHaveBeenCalledTimes(1));
    const sent = calls.handIn.mock.calls[0]?.[0] as FormData;
    expect(sent.get("homeworkId")).toBe("hw_1");
    expect(sent.get("body")).toBe("Q4: 12.5 m/s");
    expect(sent.get("files")).toBe("[]");
    await waitFor(() => expect(calls.loadHomework).toHaveBeenCalledTimes(2));
  });

  it("says so when due dates could not be read, and still lists the homework", async () => {
    calls.loadHomework.mockResolvedValue({ ok: false, error: "Due dates and handing work in are not switched on for this account yet." });
    board();

    expect((await screen.findByRole("alert")).textContent).toMatch(/listed without its due dates/);
    expect(screen.getByText(/Paper 2, questions 4 to 7/)).toBeTruthy();
    expect(screen.queryByText(/^Overdue/)).toBeNull();
  });
});

describe("ClassesBoard cancelled class", () => {
  /** A class the student cancelled, as the schedule action stores it. */
  const cancelled = (over: Partial<StudentClass>) =>
    klass({
      status: "cancelled",
      attendance: null,
      topicsCovered: null,
      homework: null,
      lessonNoteId: null,
      cancelledBy: "student",
      ...over,
    });

  it("shows what was charged from the fee column, beside a note that names no amount", async () => {
    // Five hours' notice at a 50% fee on a ₹1,500.00 class.
    const { note } = cancellationOutcome({
      startsAt: Date.parse("2026-11-25T10:00:00.000Z"),
      now: Date.parse("2026-11-25T05:00:00.000Z"),
      policy: { freeHours: 24, lateFeePercent: 50, sessionValueMinor: 150_000, currency: "INR", consumesSession: true },
    });
    board({ classes: [cancelled({ cancellationFee: "750.00", cancellationNote: `${note} — Exam clash` })] });

    const row = (await screen.findByText("Fee: ₹750.00")).closest("li")!;
    const shown = within(row).getByText(/inside the 24-hour notice period/).textContent;
    expect(shown).toContain("50% of the class value. — Exam clash");
    expect(shown).not.toMatch(/₹|\d\.\d{2}/);
  });

  it("shows no fee line when nothing was charged", async () => {
    board({ classes: [cancelled({ cancellationFee: "0.00", cancellationNote: "Cancelling this class now is free." })] });

    await screen.findByText("Cancelling this class now is free.");
    expect(screen.queryByText(/^Fee:/)).toBeNull();
  });

  it("shows the fee the IBGram team charged for a missed class", async () => {
    board({ classes: [cancelled({ status: "no_show", cancelledBy: "admin", cancellationFee: "1500.00" })] });

    expect(await screen.findByText("Fee: ₹1,500.00")).toBeTruthy();
  });
});

describe("ClassesBoard class moved late", () => {
  /** Still scheduled, two days after NOW, as a late move leaves it. */
  const moved = (over: Partial<StudentClass>) =>
    klass({
      status: "scheduled",
      scheduledAt: new Date("2026-12-02T10:00:00.000Z"),
      attendance: null,
      topicsCovered: null,
      homework: null,
      lessonNoteId: null,
      ...over,
    });

  /** What `rescheduleClassAction` stores for a move with five hours' notice at a 50% fee. */
  const lateNote = `Moved late. ${
    cancellationOutcome({
      startsAt: Date.parse("2026-11-25T10:00:00.000Z"),
      now: Date.parse("2026-11-25T05:00:00.000Z"),
      action: "reschedule",
      policy: { freeHours: 24, lateFeePercent: 50, sessionValueMinor: 150_000, currency: "INR", consumesSession: true },
    }).note
  }`;

  it("keeps the fee the move charged on the upcoming row, without the note", async () => {
    board({ classes: [moved({ cancellationFee: "750.00", cancellationNote: lateNote })] });

    const row = (await screen.findByText(/Moved late · Fee: ₹750\.00/)).closest("li")!;
    expect(row.textContent).not.toContain("notice period");
  });

  it("keeps it on a still-scheduled class whose time has passed", async () => {
    board({
      classes: [moved({ scheduledAt: new Date("2026-11-29T10:00:00.000Z"), cancellationFee: "750.00", cancellationNote: lateNote })],
    });

    expect(await screen.findByText("Moved late · Fee: ₹750.00")).toBeTruthy();
  });

  it("says nothing of a move on a class that was not charged for one", async () => {
    board({ classes: [moved({}), moved({ id: "ts_2", cancellationFee: "0.00" })] });

    expect(await screen.findAllByText(/^Online · 60 minutes/)).toHaveLength(2);
    expect(screen.queryByText(/Moved late/)).toBeNull();
  });
});

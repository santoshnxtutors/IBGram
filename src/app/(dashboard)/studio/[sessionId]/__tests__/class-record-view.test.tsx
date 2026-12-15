import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClassRecord } from "@/lib/student/class-record";
import { RECAP_EMPTY } from "@/lib/studio/recap";

/**
 * The record page says things a family believes, so what is pinned here is
 * which sentence appears in which state — the three that used to collapse
 * into one:
 *
 *   - a section with nothing in it ("No questions were pinned in class"),
 *   - a section whose source is missing on this database,
 *   - a note the tutor wrote and has not shared, which is not "nothing was
 *     written down".
 *
 * And that a board is fetched only when somebody asks for it, through the
 * action that checks who they are.
 */

const action = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../still-actions", () => ({ loadBoardStillAction: action.load }));

const { ClassRecordView } = await import("../ClassRecord");

type Loaded = Extract<ClassRecord, { state: "ok" }>;

const AT = new Date("2026-03-04T11:00:00.000Z");

function record(over: Partial<Loaded> = {}): Loaded {
  return {
    state: "ok",
    sessionId: "ts_1",
    subject: "Mathematics AA HL",
    tutorName: "Priya Menon",
    studentName: "Asha Rao",
    scheduledAt: AT,
    status: "completed",
    sections: [
      { key: "topics", heading: "What we covered", lines: ["Integration by parts"], empty: false },
      { key: "homework", heading: "Homework", lines: ["Exercise 4B"], empty: false },
      { key: "attendance", heading: "Attendance", lines: ["Asha Rao: Present"], empty: false },
    ],
    noteWithheld: false,
    studioMigrated: true,
    boards: [],
    doubts: [],
    editedRecap: null,
    ...over,
  };
}

const back = { href: "/student/schedule/", label: "Back to Classes" };

/** The class time prints once the viewer's zone resolves; wait for it so nothing updates after the test. */
const settled = () => screen.findByText(/2026/);

beforeEach(() => action.load.mockReset());
afterEach(cleanup);

describe("ClassRecordView", () => {
  it("says a class had no pinned questions only when it can see the questions", async () => {
    render(<ClassRecordView record={record()} back={back} />);
    await settled();
    expect(screen.getByText(RECAP_EMPTY.doubts)).toBeTruthy();
    expect(screen.getByText(RECAP_EMPTY.board)).toBeTruthy();
    cleanup();

    render(<ClassRecordView record={record({ studioMigrated: false })} back={back} />);
    await settled();
    expect(screen.queryByText(RECAP_EMPTY.doubts)).toBeNull();
    expect(screen.queryByText(RECAP_EMPTY.board)).toBeNull();
    expect(screen.getByText(/Pinned questions is not switched on yet/)).toBeTruthy();
  });

  it("calls a held-back note held back, not missing", async () => {
    render(<ClassRecordView record={record({ noteWithheld: true })} back={back} />);
    await settled();

    expect(screen.getAllByText("Your tutor has written this up but not shared it yet.")).toHaveLength(2);
    expect(screen.queryByText("Integration by parts")).toBeNull();
    expect(screen.queryByText(RECAP_EMPTY.topics)).toBeNull();
  });

  it("fetches a board only when it is asked for, through the checked action", async () => {
    action.load.mockResolvedValue({ ok: true, elements: [] });
    render(
      <ClassRecordView
        record={record({
          boards: [{ id: "snap_1", at: AT }],
          doubts: [{ id: "pin_1", text: "why the sign flips", at: AT, boardSnapshotId: "snap_0" }],
        })}
        back={back}
      />,
    );

    expect(action.load).not.toHaveBeenCalled();
    expect(screen.getByText(/Board 1 of 1/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show the board when this was pinned" }));

    await waitFor(() => expect(screen.getByText("The board was blank when this was saved.")).toBeTruthy());
    expect(action.load).toHaveBeenCalledWith({ sessionId: "ts_1", snapshotId: "snap_0" });
  });

  it("names a board by its page where the room recorded one", async () => {
    render(<ClassRecordView record={record({ boards: [{ id: "old", at: AT }, { id: "s2", at: AT, page: 2 }] })} back={back} />);
    await settled();

    expect(screen.getByText(/Board 1 of 2/)).toBeTruthy();
    expect(screen.getByText(/Page 2 · saved/)).toBeTruthy();
  });

  it("says so when a board cannot be opened, rather than showing an empty canvas", async () => {
    action.load.mockResolvedValue({ ok: false });
    render(<ClassRecordView record={record({ boards: [{ id: "snap_1", at: AT }] })} back={back} />);

    fireEvent.click(screen.getByRole("button", { name: "Show the board" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be opened/));
  });

  it("leads with the recap the tutor wrote, and keeps the assembled sections below it", async () => {
    const editedRecap = { body: "We nailed the chain rule.\nNext: parts.", at: AT };
    render(<ClassRecordView record={record({ editedRecap })} back={back} />);
    await screen.findAllByText(/2026/);

    expect(screen.getByText("From your tutor")).toBeTruthy();
    expect(screen.getByText(/We nailed the chain rule\./)).toBeTruthy();
    expect(screen.getByText("Integration by parts")).toBeTruthy();
  });
});

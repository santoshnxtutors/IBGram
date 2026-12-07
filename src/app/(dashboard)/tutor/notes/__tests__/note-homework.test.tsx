/**
 * Homework on the note desk — teacherplan T3, "homework with a due date and
 * attachments".
 *
 * The due date and the files live on the `Homework` row, not on the desk's
 * note, and the save writes whatever the form holds. So the property pinned
 * here is the one that loses data if it breaks: an edited note cannot be
 * saved until its tracked homework has loaded into the form, and what loaded
 * is what is sent back. A save that ran first would send an empty date and no
 * files, and strip both from homework the student is already working to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { NoteDesk as NoteDeskData, NoteRow, TimetableClass } from "../../_lib/t3-data";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const actions = vi.hoisted(() => ({ save: vi.fn(), tracked: vi.fn(), classLibrary: vi.fn() }));

vi.mock("../../_lib/t3-actions", () => ({
  saveLessonNoteAction: actions.save,
  noteHomeworkAction: actions.tracked,
}));
vi.mock("../../_lib/t3-library-actions", () => ({
  classLibraryAction: actions.classLibrary,
  noteTemplateUsedAction: vi.fn(),
  detachResourceAction: vi.fn(),
}));

import { NoteDesk } from "../NoteDesk";

afterEach(cleanup);

const klass: TimetableClass = {
  id: "s-1",
  subject: "Physics HL",
  status: "completed",
  mode: "online",
  startsAt: "2026-11-28T10:30:00.000Z",
  endsAt: "2026-11-28T11:30:00.000Z",
  durationMinutes: 60,
  date: "2026-11-28",
  clock: "16:00–17:00",
  studentId: "u-1",
  studentName: "Asha Rao",
  meetLink: null,
  studioHref: null,
  packageId: null,
  value: "800.00",
  currency: "INR",
  tutorMark: null,
  studentMark: "present",
  hasNote: true,
  clashes: [],
};

const written: NoteRow = {
  session: klass,
  doubts: [],
  doubtHomework: "",
  note: {
    id: "n-1",
    topicsCovered: "Projectile motion.",
    homework: "Paper 2, questions 4 to 7.",
    studentRating: null,
    privateNote: null,
    sharedWithParent: true,
  },
};

const worksheet = { url: "/api/media/homework/set/s-1/lz3-ab12-worksheet.pdf", name: "worksheet.pdf", mime: "application/pdf", size: 9_000 };

/** The written note, opened for editing as the tutor would. */
const openWritten = () => {
  const desk: NoteDeskData = { zone: "Asia/Kolkata", awaiting: [], written: [written] };
  render(<NoteDesk desk={desk} />);
  fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
};

const saveButton = () => screen.getByRole("button", { name: /Update the note|Save the note|Waiting/ }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  actions.classLibrary.mockResolvedValue({ ok: true, templates: [], resources: [] });
  actions.save.mockResolvedValue({ ok: true, message: "Note updated." });
});

describe("homework on an edited note", () => {
  it("cannot be saved until the due date and files have loaded, then sends them back", async () => {
    let answer!: (value: unknown) => void;
    actions.tracked.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    openWritten();

    expect(actions.tracked).toHaveBeenCalledWith("s-1");
    expect(saveButton().disabled).toBe(true);

    answer({ ok: true, homework: { due: "2026-12-03", files: [worksheet], handedIn: 0 } });
    const due = (await screen.findByLabelText("Due by")) as HTMLInputElement;
    expect(due.value).toBe("2026-12-03");
    expect(screen.getByRole("link", { name: "worksheet.pdf" })).toBeTruthy();
    expect(saveButton().disabled).toBe(false);

    fireEvent.click(saveButton());
    await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(1));
    const sent = actions.save.mock.calls[0]?.[0] as FormData;
    expect(sent.get("homeworkDue")).toBe("2026-12-03");
    expect(JSON.parse(String(sent.get("homeworkFiles")))).toEqual([worksheet]);
  });

  it("stays unsaveable, and says why, when the tracked homework cannot be read", async () => {
    // Saving anyway is the data-loss path: the form would hold no date and no files.
    actions.tracked.mockResolvedValue({ ok: false, error: "The teaching tables are not switched on in this environment yet." });
    openWritten();

    expect((await screen.findByRole("alert")).textContent).toMatch(/not switched on/);
    expect(saveButton().disabled).toBe(true);
  });

  it("says when the student has handed it in, which is why it cannot be cleared", async () => {
    actions.tracked.mockResolvedValue({ ok: true, homework: { due: "", files: [], handedIn: 1 } });
    openWritten();

    expect(await screen.findByText(/has handed this homework in/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Mark it/ }).getAttribute("href")).toBe("/tutor/homework/");
  });
});

describe("homework on a new note", () => {
  it("has nothing to wait for, and sends no date and no files", async () => {
    // A class not written up yet has no tracked row, so no load and no delay.
    const desk: NoteDeskData = { zone: "Asia/Kolkata", awaiting: [{ ...written, note: null }], written: [] };
    render(<NoteDesk desk={desk} />);
    fireEvent.change(screen.getByLabelText(/What the lesson covered/), { target: { value: "Projectile motion." } });

    fireEvent.click(saveButton());

    await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(1));
    expect(actions.tracked).not.toHaveBeenCalled();
    const sent = actions.save.mock.calls[0]?.[0] as FormData;
    expect(sent.get("homeworkDue")).toBe("");
    expect(sent.get("homeworkFiles")).toBe("[]");
  });
});

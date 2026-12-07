/**
 * Starting a lesson note from a plan — W3-02, and the per-class half of W3-03.
 *
 * `applyTemplate` and `loadTemplatesForClass` were written for this form and
 * never reached it: the note desk had no picker, so a saved plan was one tap
 * away nowhere, and `noteTemplateUsedAction` — the one writer of a plan's use
 * count — never ran from a lesson note. The picker's order and the library's
 * "Taught N times" were reading columns that nothing here wrote.
 *
 * Pinned: the picker asks for THIS class's plans; applying one appends to what
 * the tutor typed and never carries the plan's private notes; the count moves
 * when the note is saved and not before; and what is attached to the class is
 * listed with a detach that names the class.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { LessonTemplate } from "@/lib/tutor/templates";
import type { TutorResource } from "@/lib/tutor/resources";
import type { NoteDesk as NoteDeskData, NoteRow, TimetableClass } from "../../_lib/t3-data";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: nav.refresh }) }));

/**
 * Mocked, because what is under test is the CALL — the reasoning
 * `library.test.tsx` gives. The real actions resolve a session and write rows.
 */
const actions = vi.hoisted(() => ({
  save: vi.fn(),
  classLibrary: vi.fn(),
  noteUsed: vi.fn(),
  detach: vi.fn(),
}));

vi.mock("../../_lib/t3-actions", () => ({ saveLessonNoteAction: actions.save }));
vi.mock("../../_lib/t3-library-actions", () => ({
  classLibraryAction: actions.classLibrary,
  noteTemplateUsedAction: actions.noteUsed,
  detachResourceAction: actions.detach,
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
  hasNote: false,
  clashes: [],
};

const row: NoteRow = { session: klass, doubts: [], doubtHomework: "", note: null };
const desk: NoteDeskData = { zone: "Asia/Kolkata", awaiting: [row], written: [] };

const secret = "They always drop the sign on the vertical component.";

const plan = (over: Partial<LessonTemplate> = {}): LessonTemplate => ({
  id: "plan-1",
  name: "Projectiles intro",
  subject: "Physics HL",
  topics: "Resolve the components, then two past-paper questions.",
  homework: "Paper 2, questions 4 to 7.",
  notes: secret,
  durationMinutes: 60,
  usageCount: 3,
  lastUsedAt: new Date("2026-11-20T00:00:00Z"),
  ...over,
});

const worksheet: TutorResource = {
  id: "res-1",
  title: "Projectile worksheet",
  description: null,
  kind: "link",
  assetId: null,
  url: "https://example.com/projectiles.pdf",
  subject: "Physics",
  createdAt: new Date("2026-11-01T00:00:00Z"),
};

const library = (templates: LessonTemplate[] = [plan()], resources: TutorResource[] = []) => ({
  ok: true as const,
  templates,
  resources,
});

const topics = () => screen.getByLabelText(/What the lesson covered/) as HTMLTextAreaElement;
const homework = () => screen.getByLabelText(/^Homework/) as HTMLTextAreaElement;
const useButton = () => screen.getByRole("button", { name: "Use this plan" });

/** The desk, its first class open (as it opens itself), with the plan list showing. */
const openPlans = async () => {
  render(<NoteDesk desk={desk} />);
  fireEvent.click(await screen.findByRole("button", { name: /Start from a lesson plan/ }));
};

describe("starting a note from a plan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.classLibrary.mockResolvedValue(library());
    actions.save.mockResolvedValue({ ok: true, message: "Saved." });
    actions.noteUsed.mockResolvedValue({ ok: true, message: "" });
  });

  it("asks for the plans of the class being written up, by its id", async () => {
    // The action reads the subject off the class row, and the subject decides
    // which plans lead — so the class id is the whole request, and the wrong
    // one would put another lesson's plans first.
    render(<NoteDesk desk={desk} />);
    await screen.findByRole("button", { name: /Start from a lesson plan/ });

    expect(actions.classLibrary).toHaveBeenCalledWith("s-1");
  });

  it("lists the plans in the order they arrive", async () => {
    // The server has already put this subject's plans first and then the ones
    // taught most recently. A re-sort here — alphabetical is the tempting one —
    // would bury the plans a tutor teaches weekly under the ones written once.
    actions.classLibrary.mockResolvedValue(
      library([plan({ id: "b", name: "Zeta drills" }), plan({ id: "a", name: "Alpha intro" })]),
    );
    await openPlans();

    const rows = screen.getAllByRole("button", { name: "Use this plan" }).map((button) => button.closest("li")?.textContent);
    expect(rows[0]).toContain("Zeta drills");
    expect(rows[1]).toContain("Alpha intro");
  });

  it("appends to what the tutor typed, and never copies the plan's private notes", async () => {
    // Both family-visible boxes are read by the parent report, so a leak puts
    // the tutor's candid note on the plan in front of the family, for every
    // lesson taught from it — the one rule `applyTemplate` exists to enforce.
    // Appending, because a tutor halfway through a note has work to lose.
    await openPlans();
    fireEvent.change(topics(), { target: { value: "Recap of last week." } });

    fireEvent.click(useButton());

    expect(topics().value).toBe(`Recap of last week.\n\n${plan().topics}`);
    expect(homework().value).toBe(plan().homework);
    for (const box of screen.getAllByRole("textbox")) {
      expect((box as HTMLTextAreaElement).value).not.toContain(secret);
    }

    // A double tap is the easy mistake, and the family would read the plan twice.
    fireEvent.click(useButton());
    expect(topics().value).toBe(`Recap of last week.\n\n${plan().topics}`);
  });

  it("warns when the plan is built for a different length of class", async () => {
    // Here, not in the library, because this is where the class's length is
    // known: a 90-minute plan dropped into a 60-minute class will not fit, and
    // the moment to say so is before it is chosen.
    actions.classLibrary.mockResolvedValue(library([plan({ durationMinutes: 90 })]));
    await openPlans();

    expect(screen.getByText(/built for 90 minutes and this class is 60/)).toBeInTheDocument();
  });

  it("counts the plan as taught when the note is saved, not when it is applied", async () => {
    // A plan applied to a note that is then closed unsaved was not taught
    // from. On the save it was — and this is the only path from a lesson note
    // to the count that the picker's order and "Taught N times" read.
    await openPlans();
    fireEvent.click(useButton());

    expect(actions.noteUsed).not.toHaveBeenCalled();
    // The picker sits inside the note's own form, so a button that forgot its
    // type would have saved the note on the spot.
    expect(actions.save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save the note" }));

    await waitFor(() => expect(actions.noteUsed).toHaveBeenCalledTimes(1));
    expect((actions.noteUsed.mock.calls[0]?.[0] as FormData).get("id")).toBe("plan-1");
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled());
  });

  it("does not count a plan when the save fails", async () => {
    actions.save.mockResolvedValue({ ok: false, error: "This class was cancelled, so there is no lesson to write up." });
    await openPlans();
    fireEvent.click(useButton());
    fireEvent.click(screen.getByRole("button", { name: "Save the note" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("cancelled");
    expect(actions.noteUsed).not.toHaveBeenCalled();
  });

  it("says there are no plans yet, rather than offering an empty picker", async () => {
    actions.classLibrary.mockResolvedValue(library([]));
    render(<NoteDesk desk={desk} />);

    expect(await screen.findByText(/No lesson plans yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start from a lesson plan/ })).toBeNull();
  });

  it("still lets the tutor write the note when the library cannot be read", async () => {
    // The library is a help, not a gate. Its failure is a sentence beside a
    // form that still works, not an alert over one that does not.
    actions.classLibrary.mockResolvedValue({ ok: false, error: "The library is not switched on in this environment yet." });
    render(<NoteDesk desk={desk} />);

    expect(await screen.findByText(/not switched on/)).toBeInTheDocument();
    expect(topics()).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("what is attached to the class", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.detach.mockResolvedValue({ ok: true, message: "Detached." });
  });

  it("is listed with the note, and taken back by the class rather than the student", async () => {
    // The attach on a class wrote the class's key, so the detach has to send
    // the class id — the student's would compute a key nobody wrote.
    actions.classLibrary.mockResolvedValue(library([], [worksheet]));
    render(<NoteDesk desk={desk} />);

    expect(await screen.findByText("Projectile worksheet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Detach" }));

    await waitFor(() => expect(actions.detach).toHaveBeenCalledTimes(1));
    const form = actions.detach.mock.calls[0]?.[0] as FormData;
    expect(form.get("sessionId")).toBe("s-1");
    expect(form.get("studentId")).toBeNull();
    // Inside the note's form too: detaching must not save a half-written note.
    expect(actions.save).not.toHaveBeenCalled();
  });
});

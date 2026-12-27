/**
 * Attaching library material to a class or a student — W2-04 and W3-03.
 *
 * The same shape of defect as W1-06 in `library.test.tsx`: the writes existed
 * and nothing called them. `attachResourceAction` and `detachResourceAction`
 * had no caller outside a source-reading gate test, so the student's class
 * Resources slot — which `classes-loader.ts` fills from `ResourceLink` — was
 * empty for every student, while this page told the tutor "You can attach
 * them to a class or to one student."
 *
 * So, as there, what is pinned is WIRING: the control exists, it sends exactly
 * one of the two ids (the action refuses a request carrying both), and a
 * refusal is shown rather than swallowed. The loader halves at the bottom pin
 * what the picker offers and what the student's page reads back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { TutorResource } from "@/lib/tutor/resources";

/** Mocked for the reason `library.test.tsx` gives: what is under test is the CALL. */
const actions = vi.hoisted(() => ({
  targets: vi.fn(),
  attach: vi.fn(),
  detach: vi.fn(),
}));

vi.mock("../../_lib/t3-library-actions", () => ({
  attachTargetsAction: actions.targets,
  attachResourceAction: actions.attach,
  detachResourceAction: actions.detach,
  noteTemplateUsedAction: vi.fn(),
  retireTemplateAction: vi.fn(),
  saveTemplateAction: vi.fn(),
  retireResourceAction: vi.fn(),
  saveResourceAction: vi.fn(),
}));

/** The loader half: the database, and the two scoped loaders it builds on, are spies. */
const db = vi.hoisted(() => ({
  linkFindMany: vi.fn(),
  loadTimetable: vi.fn(),
  loadRoster: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn() }));
vi.mock("@/lib/db", () => {
  const prisma = { resourceLink: { findMany: db.linkFindMany } };
  return { prisma, default: prisma };
});
vi.mock("../../_lib/t3-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../_lib/t3-data")>()),
  loadTimetable: db.loadTimetable,
}));
vi.mock("../../_lib/t5-data", () => ({ loadRoster: db.loadRoster }));

import { Library } from "../Library";
import { AttachedResources } from "../AttachedResources";
import { loadAttachTargets, loadStudentResources } from "../../_lib/t3-library-data";
import type { TimetableClass, TutorScope } from "../../_lib/t3-data";

afterEach(cleanup);

const worksheet = (over: Partial<TutorResource> = {}): TutorResource => ({
  id: "res-1",
  title: "Projectile worksheet",
  description: null,
  kind: "link",
  assetId: null,
  url: "https://example.com/projectiles.pdf",
  subject: "Physics",
  createdAt: new Date("2026-11-01T00:00:00Z"),
  ...over,
});

const offered = {
  ok: true as const,
  targets: {
    classes: [{ id: "s-1", label: "Physics HL · Asha Rao — 2026-12-03 16:00–17:00" }],
    students: [{ id: "u-1", label: "Asha Rao · Physics HL" }],
  },
};

/** The library on its Resources tab, with one resource on it. */
const showResources = () => {
  render(<Library templates={[]} grouped={[{ subject: "Physics", items: [worksheet()] }]} />);
  fireEvent.click(screen.getByRole("tab", { name: "Resources" }));
};

const pickerLabel = "Attach “Projectile worksheet” to";

/** ...and the picker open on that row, loaded. */
const openPicker = async () => {
  showResources();
  fireEvent.click(screen.getByRole("button", { name: "Attach" }));
  return (await screen.findByLabelText(pickerLabel)) as HTMLSelectElement;
};

const sent = (spy: typeof actions.attach) => spy.mock.calls[0]?.[0] as FormData;

describe("attaching from a library row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.targets.mockResolvedValue(offered);
    actions.attach.mockResolvedValue({ ok: true, message: '"Projectile worksheet" attached.' });
  });

  it("offers the control on the row at all — no caller was the whole bug", () => {
    showResources();
    expect(screen.getByRole("button", { name: "Attach" })).toBeInTheDocument();
  });

  it("asks what it can attach to when the picker opens, and only the once", async () => {
    // The roster is not a cheap read and most visits to the library attach
    // nothing, so nothing is fetched with the page; reopening the picker
    // reuses the first answer rather than asking again.
    showResources();
    expect(actions.targets).not.toHaveBeenCalled();

    const toggle = screen.getByRole("button", { name: "Attach" });
    fireEvent.click(toggle);
    await screen.findByLabelText(pickerLabel);
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await screen.findByLabelText(pickerLabel);

    expect(actions.targets).toHaveBeenCalledTimes(1);
  });

  it("attaches to a class by the class id alone", async () => {
    // The action refuses a request that names both a class and a student, so
    // the id that is NOT sent matters as much as the one that is.
    const select = await openPicker();
    fireEvent.change(select, { target: { value: "session:s-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach it" }));

    await waitFor(() => expect(actions.attach).toHaveBeenCalledTimes(1));
    const form = sent(actions.attach);
    expect(form.get("resourceId")).toBe("res-1");
    expect(form.get("sessionId")).toBe("s-1");
    expect(form.get("studentId")).toBeNull();
    expect(await screen.findByRole("status")).toHaveTextContent("attached");
  });

  it("attaches to a student by the student id alone", async () => {
    const select = await openPicker();
    fireEvent.change(select, { target: { value: "student:u-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach it" }));

    await waitFor(() => expect(actions.attach).toHaveBeenCalledTimes(1));
    const form = sent(actions.attach);
    expect(form.get("studentId")).toBe("u-1");
    expect(form.get("sessionId")).toBeNull();
  });

  it("asks for a choice rather than sending an empty one", async () => {
    // The placeholder is disabled, so an untouched picker submits nothing,
    // which the action would answer with "one or the other". The tutor gets
    // the plainer sentence and no request is made.
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Attach it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a class or a student");
    expect(actions.attach).not.toHaveBeenCalled();
  });

  it("shows a refusal, and does not claim it attached", async () => {
    actions.attach.mockResolvedValue({ ok: false, error: "That student is not one of yours." });
    const select = await openPicker();
    fireEvent.change(select, { target: { value: "student:u-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("not one of yours");
    expect(screen.queryByText(/attached\./)).toBeNull();
  });

  it("explains an empty picker instead of offering an empty list", async () => {
    // A tutor with nothing booked and no current students has nothing to
    // attach to, and an empty select reads as broken. The sentence says what
    // would fill it.
    actions.targets.mockResolvedValue({ ok: true, targets: { classes: [], students: [] } });
    showResources();
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));

    expect(await screen.findByText(/Nothing to attach it to yet/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("taking an attachment back", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.detach.mockResolvedValue({ ok: true, message: "Detached." });
  });

  it("detaches a class attachment by the class, never by the student", async () => {
    // The detach recomputes the key the attach wrote. The student's id on a
    // class attachment computes a key nobody wrote, and the answer would be
    // "That was not attached" about a worksheet the student can still open.
    render(
      <AttachedResources items={[{ resource: worksheet(), target: { kind: "session", sessionId: "s-1" }, on: null }]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Detach" }));

    await waitFor(() => expect(actions.detach).toHaveBeenCalledTimes(1));
    const form = sent(actions.detach);
    expect(form.get("resourceId")).toBe("res-1");
    expect(form.get("sessionId")).toBe("s-1");
    expect(form.get("studentId")).toBeNull();
    expect(await screen.findByRole("status")).toHaveTextContent("no longer see it");
  });

  it("detaches a direct attachment by the student", async () => {
    render(
      <AttachedResources
        items={[{ resource: worksheet(), target: { kind: "student", studentId: "u-1" }, on: "Given to them directly" }]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Detach" }));

    await waitFor(() => expect(actions.detach).toHaveBeenCalledTimes(1));
    expect(sent(actions.detach).get("studentId")).toBe("u-1");
    expect(sent(actions.detach).get("sessionId")).toBeNull();
  });

  it("keeps the row and says why when the detach is refused", async () => {
    actions.detach.mockResolvedValue({ ok: false, error: "That was not attached." });
    render(
      <AttachedResources items={[{ resource: worksheet(), target: { kind: "session", sessionId: "s-1" }, on: null }]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Detach" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("not attached");
    // The button takes its name back a moment after the refusal appears.
    await waitFor(() => expect(screen.getByRole("button", { name: "Detach" })).toBeEnabled());
    expect(screen.queryByText(/no longer see it/)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The two reads behind it                                                    */
/* -------------------------------------------------------------------------- */

const scope: TutorScope = {
  tutorId: "tutor-1",
  userId: "user-1",
  displayName: "A Tutor",
  timezone: "Asia/Kolkata",
  currency: "INR",
  hourlyRate: null,
};

const klass = (over: Partial<TimetableClass> = {}): TimetableClass => ({
  id: "s-1",
  subject: "Physics HL",
  status: "scheduled",
  mode: "online",
  startsAt: "2026-12-03T10:30:00.000Z",
  endsAt: "2026-12-03T11:30:00.000Z",
  durationMinutes: 60,
  date: "2026-12-03",
  clock: "16:00–17:00",
  studentId: "u-1",
  studentName: "Asha Rao",
  meetLink: null,
  studioHref: null,
  packageId: null,
  value: "800.00",
  currency: "INR",
  tutorMark: null,
  studentMark: null,
  hasNote: false,
  clashes: [],
  ...over,
});

const timetable = (classes: TimetableClass[]) => ({
  zone: "Asia/Kolkata",
  from: "2026-11-30",
  to: "2026-12-14",
  classes,
  clashing: [],
});

const rosterRow = (over: { id: string; readOnly?: boolean }) => ({
  displayName: "Asha Rao",
  subject: "Physics HL",
  status: over.readOnly ? "past" : "active",
  readOnly: false,
  ...over,
});

describe("what the picker offers", () => {
  const NOW = new Date("2026-11-30T09:00:00Z");

  beforeEach(() => vi.clearAllMocks());

  it("offers only classes somebody will sit, and only students still being taught", async () => {
    // A cancelled or moved class will not be sat, and a class with no student
    // reaches nobody — the student's page finds class material through the
    // class's student. A past student's record is read-only by the roster
    // rule, and a list of everyone ever taught buries this week's four.
    db.loadTimetable.mockResolvedValue(
      timetable([
        klass({ id: "keep" }),
        klass({ id: "cancelled", status: "cancelled" }),
        klass({ id: "moved", status: "rescheduled" }),
        klass({ id: "nobody", studentId: null, studentName: "No student attached" }),
      ]),
    );
    db.loadRoster.mockResolvedValue({ rows: [rosterRow({ id: "now" }), rosterRow({ id: "then", readOnly: true })] });

    const targets = await loadAttachTargets(scope, NOW);
    if (targets === "migration-pending") throw new Error("expected the picker's lists");

    expect(targets.classes.map((offer) => offer.id)).toEqual(["keep"]);
    expect(targets.students.map((offer) => offer.id)).toEqual(["now"]);
    // Worded on the server in the tutor's own zone, as the note desk shows a
    // class, so the picker and the desk name the same lesson the same way.
    expect(targets.classes[0]?.label).toBe("Physics HL · Asha Rao — 2026-12-03 16:00–17:00");

    // From now, not from the start of the week: a class already taught is the
    // note desk's to show, and offering it here would be offering the past.
    expect(db.loadTimetable.mock.calls[0]?.[1]).toEqual(NOW);
  });

  it("passes a missing calendar through as a sentence rather than offering nothing", async () => {
    // An empty picker tells the tutor they have no classes. A table that is
    // not there is a different fact, and the action words it as one.
    db.loadTimetable.mockResolvedValue("migration-pending");
    db.loadRoster.mockResolvedValue({ rows: [rosterRow({ id: "now" })] });

    await expect(loadAttachTargets(scope, NOW)).resolves.toBe("migration-pending");
  });
});

describe("what a student's page reads back", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads links on the student AND on their classes, as the student's own page does", async () => {
    // `classes-loader.ts` shows the student both kinds. Reading only the
    // direct ones would leave the tutor's page saying nothing is attached
    // while the student opens a worksheet on Tuesday's class — with nowhere
    // on the tutor's side to take it back from.
    const lesson = { id: "s-1", subject: "Physics HL", scheduledAt: new Date("2026-12-03T10:30:00Z") };
    db.linkFindMany.mockResolvedValue([
      { session: null, resource: worksheet({ id: "direct" }) },
      { session: lesson, resource: worksheet({ id: "on-class" }) },
    ]);

    const attached = await loadStudentResources({ tutorId: "tutor-1" }, "u-1");

    const args = db.linkFindMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
    expect(args.where.OR).toEqual([{ studentId: "u-1" }, { session: { studentId: "u-1" } }]);
    // Through the resource's owner: material from another tutor's library is
    // not this tutor's to see, or to take back.
    expect(args.where.resource).toEqual({ tutorId: "tutor-1", isActive: true });

    // The class rides along, because detaching needs to know which key to
    // remove — a class attachment is taken back by the class.
    expect(attached).toEqual([
      expect.objectContaining({ session: null, resource: expect.objectContaining({ id: "direct" }) }),
      expect.objectContaining({ session: lesson, resource: expect.objectContaining({ id: "on-class" }) }),
    ]);
  });

  it("answers with a sentence rather than throwing when the table is absent", async () => {
    // Matched on the Prisma code. The student's page renders `NotMigrated`
    // from this; an exception would be a 500 on the whole record.
    db.linkFindMany.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    await expect(loadStudentResources({ tutorId: "tutor-1" }, "u-1")).resolves.toBe("migration-pending");
  });
});

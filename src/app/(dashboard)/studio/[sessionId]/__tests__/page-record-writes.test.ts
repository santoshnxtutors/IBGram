import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The `page.add` and `page.tag` rows are what the recap and the class record
 * list as "on the board" (`lessonPagesFromEvents`). So a cleared tag has to be
 * written, or the old one is printed; a page inserted from a template has to
 * carry the template's tag, or neither shows it; and only the tutor's pages, in
 * a live class, may be written, or anybody can push the tagged pages out of the
 * list.
 */

type Seat = { userId: string; role: string; invisible: boolean } | null;

const db = vi.hoisted(() => ({
  seat: null as Seat,
  live: true,
  rows: [] as Array<{ kind: string; payload: unknown }>,
  studioEvent: { create: vi.fn(), findMany: vi.fn() },
  // The rest of what the recap and the class record read.
  studioRoom: { findUnique: vi.fn() },
  teachingSession: { findFirst: vi.fn() },
  tutor: { findFirst: vi.fn(async () => null) },
  attendance: { findMany: vi.fn(async () => []) },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/seat", () => ({
  participantOf: vi.fn(async () => db.seat),
  liveRoom: vi.fn(async () => (db.live ? { status: "live" } : null)),
}));
vi.mock("@/lib/studio/doubts", () => ({ doubtsForSession: vi.fn(async () => []) }));
vi.mock("@/lib/studio/presence-store", () => ({ presenceByRoom: vi.fn() }));
vi.mock("../../../tutor/_lib/t3-actions", () => ({ markAttendanceAction: vi.fn(), saveLessonNoteAction: vi.fn() }));

const { addPageAction, tagPageAction } = await import("../pages-actions");
const { loadRecapAction } = await import("../note-actions");
const { loadClassRecord } = await import("@/lib/student/class-record");
const { isTagged, lessonPagesFromEvents } = await import("@/lib/studio/pages");

const TUTOR: Seat = { userId: "tutor-u", role: "tutor", invisible: false };
const TAG = { subject: "Maths AA HL", reference: "5.6 Integration" };
const STUDENT = { firstName: "Asha", lastName: "Rao", username: null };
const SCHEDULED = new Date(Date.UTC(2026, 11, 8, 10));

/** The tutor's recap draft, as `Recap.tsx` loads it. */
async function recap(): Promise<string> {
  const result = await loadRecapAction({ roomId: "room-1" });
  if (!result.ok) throw new Error("expected the recap to load");
  return result.body;
}

/** The board lines of the class record the student opens, or null when it has no board section. */
async function recordBoard(): Promise<string[] | null> {
  const record = await loadClassRecord("ts_1", "stu_1", "student");
  if (record.state !== "ok") throw new Error("expected the class record to load");
  return record.sections.find((section) => section.key === "board")?.lines ?? null;
}

beforeEach(() => {
  db.seat = TUTOR;
  db.live = true;
  db.rows = [];
  db.studioEvent.create.mockReset().mockImplementation(async ({ data }: { data: { kind: string; payload: unknown } }) => {
    db.rows.push({ kind: data.kind, payload: data.payload });
    return {};
  });
  // The page rows written above, oldest first, for the page query; nothing for the rest.
  db.studioEvent.findMany.mockReset().mockImplementation(async ({ where }: { where: { kind: unknown } }) =>
    typeof where.kind === "object" && (where.kind as { in: string[] }).in.includes("page.tag")
      ? db.rows.map((row, index) => ({ ...row, at: new Date(SCHEDULED.getTime() + index * 60_000) }))
      : [],
  );
  db.studioRoom.findUnique.mockReset().mockResolvedValue({
    id: "room-1",
    sessionId: "ts_1",
    endedAt: null,
    session: { subject: "Mathematics AA HL", scheduledAt: SCHEDULED, durationMinutes: 60, studentId: "stu_1", student: STUDENT },
  });
  db.teachingSession.findFirst.mockReset().mockResolvedValue({
    id: "ts_1",
    subject: "Mathematics AA HL",
    scheduledAt: SCHEDULED,
    status: "completed",
    tutor: { displayName: "Priya Menon" },
    student: STUDENT,
    lessonNotes: [],
    attendance: [],
  });
});

describe("tagPageAction", () => {
  it("stores a cleared tag, so the recap stops printing the old one", async () => {
    await addPageAction({ roomId: "room-1", pageId: "page-3", seq: 3 });
    await tagPageAction({ roomId: "room-1", pageId: "page-3", subject: "Maths AA HL", reference: "5.6 Integration" });
    await tagPageAction({ roomId: "room-1", pageId: "page-3", subject: "  ", reference: "" });

    const page = lessonPagesFromEvents(db.rows).find((p) => p.pageId === "page-3");
    expect(page).toBeDefined();
    expect(isTagged(page!.tag)).toBe(false);
    expect(await recap()).not.toContain("5.6 Integration");
  });

  it("adds no page to the recap when Tag is pressed with empty boxes on page 1 alone", async () => {
    await tagPageAction({ roomId: "room-1", pageId: "page-1", subject: "", reference: " " });

    expect(db.rows).toHaveLength(1);
    const body = await recap();
    expect(body).not.toContain("- Page 1");
    expect(body).toContain("- No board pages were saved with this class.");
  });
});

describe("addPageAction", () => {
  const add = (pageId = "0001", tag = {}) => addPageAction({ roomId: "room-1", pageId, seq: 1, ...tag });

  it("writes nothing for a student or a parent, a template's tag included", async () => {
    db.seat = { userId: "stu", role: "student", invisible: false };
    await add("0001", TAG);
    db.seat = { userId: "par", role: "parent", invisible: false };
    await add("0001", TAG);
    expect(db.studioEvent.create).not.toHaveBeenCalled();
  });

  it("writes nothing once the class has ended, a template's tag included", async () => {
    db.live = false;
    await add("0001", TAG);
    expect(db.studioEvent.create).not.toHaveBeenCalled();
  });

  it("records the tutor's page in a live class", async () => {
    await add("page-2");
    expect(db.rows).toEqual([{ kind: "page.add", payload: { pageId: "page-2", seq: 1, role: "tutor" } }]);
  });

  it("records a template's tag with the page it starts, so the recap and the class record show it", async () => {
    await addPageAction({ roomId: "room-1", pageId: "tpl-page", seq: 2, subject: " Maths AA HL ", reference: "5.6 Integration" });

    expect(await recap()).toContain("- Page 2 — Maths AA HL · 5.6 Integration");
    expect(await recordBoard()).toEqual(["Page 1", "Page 2 — Maths AA HL · 5.6 Integration"]);
    expect(db.rows).toEqual([
      { kind: "page.add", payload: { pageId: "tpl-page", seq: 2, role: "tutor" } },
      { kind: "page.tag", payload: { pageId: "tpl-page", subject: "Maths AA HL", reference: "5.6 Integration" } },
    ]);
  });

  it("writes no tag row for a template with an empty tag", async () => {
    await addPageAction({ roomId: "room-1", pageId: "tpl-page", seq: 2, subject: "", reference: "  " });
    expect(db.rows.map((row) => row.kind)).toEqual(["page.add"]);
    expect(await recordBoard()).toBeNull();
  });

  it("records an imported page between two others with its name, for a reload to show on its tab", async () => {
    await addPageAction({ roomId: "room-1", pageId: "pdf-1", seq: 1.25, name: `  Paper 2 · 1${" ".repeat(3)}` });
    expect(db.rows).toEqual([{ kind: "page.add", payload: { pageId: "pdf-1", seq: 1.25, role: "tutor", name: "Paper 2 · 1" } }]);
    expect(lessonPagesFromEvents(db.rows)).toContainEqual({
      pageId: "pdf-1",
      tag: { subject: "", reference: "" },
      name: "Paper 2 · 1",
      seq: 1.25,
    });
  });

  it("writes nothing for a place in the rail that is not one", async () => {
    for (const seq of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 51, "2" as unknown as number]) {
      await addPageAction({ roomId: "room-1", pageId: "pdf-1", seq });
    }
    expect(db.studioEvent.create).not.toHaveBeenCalled();
  });
});

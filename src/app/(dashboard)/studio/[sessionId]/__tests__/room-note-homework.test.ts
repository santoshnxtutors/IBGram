import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The homework's due date and files, as the classroom reads and writes them.
 *
 * `saveLessonNoteAction` keeps both on the `Homework` row, not in the note's
 * words. The room looked for the date at the end of the words and found none,
 * so its form opened with no date and the next Save wrote the homework back
 * without one; the recap missed it the same way. And a page only drawn on and
 * saved leaves a `page.still` row, which the recap did not read.
 */

type Event = { roomId: string; kind: string; actorUserId: string; payload: Record<string, unknown>; at: Date };

const db = vi.hoisted(() => ({
  note: null as Record<string, unknown> | null,
  events: [] as unknown[],
  tracked: vi.fn(),
  save: vi.fn(),
}));
const events = () => db.events as Event[];

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "tutor-1" })) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: {
      findUnique: vi.fn(async () => ({ userId: "tutor-1", role: "tutor", invisible: false, removed: false })),
    },
    studioRoom: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        sessionId: "sess-1",
        endedAt: null,
        session: {
          subject: "Maths AA HL",
          scheduledAt: new Date("2026-12-15T10:00:00Z"),
          durationMinutes: 60,
          studentId: "s-1",
          student: { firstName: "Asha", lastName: "Rao", username: null },
        },
      })),
    },
    tutor: { findFirst: vi.fn(async () => ({ id: "profile-1" })) },
    lessonNote: { findUnique: vi.fn(async () => db.note) },
    attendance: { findMany: vi.fn(async () => []) },
    studioEvent: {
      create: vi.fn(),
      // As the database answers: only the kinds asked for, and only this tutor's draft.
      findFirst: vi.fn(
        async ({ where }: { where: { kind: string; actorUserId: string } }) =>
          events()
            .filter((row) => row.kind === where.kind && row.actorUserId === where.actorUserId)
            .sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { kind: { in: string[] } } }) =>
        events().filter((row) => where.kind.in.includes(row.kind)),
      ),
    },
  },
}));
vi.mock("@/lib/studio/doubts", () => ({ doubtsForSession: vi.fn(async () => []) }));
vi.mock("../../../tutor/_lib/t3-actions", () => ({
  markAttendanceAction: vi.fn(),
  saveLessonNoteAction: db.save,
  noteHomeworkAction: db.tracked,
}));

const { loadRecapAction, loadRoomNoteAction, saveRoomNoteAction } = await import("../note-actions");

const SAVED_AT = new Date("2026-12-15T10:40:00Z");
const event = (kind: string, payload: Record<string, unknown>, at = SAVED_AT): Event => ({
  roomId: "room-1",
  kind,
  actorUserId: "tutor-1",
  payload,
  at,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.events = [];
  db.note = {
    topicsCovered: "Integration by parts.",
    homework: "Paper 2, questions 4 to 7.",
    studentRating: null,
    privateNote: null,
    sharedWithParent: true,
    updatedAt: SAVED_AT,
  };
  db.tracked.mockResolvedValue({ ok: true, homework: { due: "2026-12-20", files: [], handedIn: 0 } });
  db.save.mockResolvedValue({ ok: true, message: "Note updated." });
});

describe("the note form in the classroom", () => {
  it("opens with the due date the homework was saved with", async () => {
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({
      ok: true,
      homework: "Paper 2, questions 4 to 7.",
      homeworkDue: "2026-12-20",
    });
    expect(db.tracked).toHaveBeenCalledWith("sess-1");
  });

  it("keeps that date under typing that was autosaved without one", async () => {
    db.events = [
      event("note.draft", { topicsCovered: "Integration by parts, and a recap.", homework: "", homeworkDue: "" }, new Date(SAVED_AT.getTime() + 60_000)),
    ];

    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({
      topicsCovered: "Integration by parts, and a recap.",
      homework: "Paper 2, questions 4 to 7.",
      homeworkDue: "2026-12-20",
      fromDraft: true,
    });
  });

  it("does not open at all when the date cannot be read, so a save cannot strip it", async () => {
    db.tracked.mockResolvedValue({ ok: false, error: "Something went wrong and nothing was saved." });

    expect(await loadRoomNoteAction({ roomId: "room-1" })).toEqual({ ok: false });
  });

  it("sends no files field with its save, which is what leaves the attached files alone", async () => {
    await saveRoomNoteAction({ roomId: "room-1", topicsCovered: "Integration by parts.", homework: "Paper 2.", homeworkDue: "2026-12-20" });

    const sent = db.save.mock.calls[0]?.[0] as FormData;
    expect(sent.get("homeworkDue")).toBe("2026-12-20");
    expect(sent.has("homeworkFiles")).toBe(false);
  });
});

describe("the recap", () => {
  const recap = async () => {
    const result = await loadRecapAction({ roomId: "room-1" });
    if (!result.ok) throw new Error("expected the recap to load");
    return result.body;
  };

  it("prints the due date the homework was saved with", async () => {
    expect(await recap()).toContain("- Paper 2, questions 4 to 7.\n- Due: 2026-12-20");
  });

  it("is not put together when the date cannot be read, rather than printed without it", async () => {
    db.tracked.mockResolvedValue({ ok: false, error: "Something went wrong and nothing was saved." });

    expect(await loadRecapAction({ roomId: "room-1" })).toEqual({ ok: false });
  });

  it("lists a page that was only drawn on and saved", async () => {
    db.events = [event("page.still", { pageId: "page-1", stillId: "still-1" })];

    const body = await recap();
    expect(body).toContain("- Page 1");
    expect(body).not.toContain("No board pages were saved");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The IA / EE document follows the tutor-and-student pair from lesson to
 * lesson — and only that pair. The pair is read from the room's class on the
 * server; nothing the client sends picks whose essay opens.
 */

type Row = { roomId: string; tutorId: string; studentId: string; at: number; title: string };

const ROWS: Row[] = [
  { roomId: "room-A", tutorId: "tutor-1", studentId: "stu-1", at: 1, title: "Essay of student one" },
  // Newer, same tutor, a different student: must never be handed to stu-1.
  { roomId: "room-C", tutorId: "tutor-1", studentId: "stu-2", at: 2, title: "Essay of student two" },
];

const ROOMS: Record<string, { tutorId: string; studentId: string | null }> = {
  "room-A": { tutorId: "tutor-1", studentId: "stu-1" },
  "room-B": { tutorId: "tutor-1", studentId: "stu-1" },
  "room-G": { tutorId: "tutor-1", studentId: null },
};

type Where = { roomId?: string; kind: string; room?: { session: { tutorId: string; studentId: string } } };

const db = vi.hoisted(() => ({
  studioEvent: { findFirst: vi.fn() },
  studioRoom: { findUnique: vi.fn() },
  iaEeDocument: { findFirst: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/seat", () => ({
  participantOf: vi.fn(async () => ({ userId: "u-1", role: "tutor", invisible: false })),
}));

const { loadIaEeAction, restoreIaEeRevisionAction } = await import("../iaee-actions");

beforeEach(() => {
  db.studioEvent.findFirst.mockReset().mockImplementation(async ({ where }: { where: Where }) => {
    const hits = ROWS.filter(
      (row) =>
        (where.roomId === undefined || row.roomId === where.roomId) &&
        (where.room === undefined ||
          (row.tutorId === where.room.session.tutorId && row.studentId === where.room.session.studentId)),
    ).sort((a, b) => b.at - a.at);
    const hit = hits[0];
    return hit ? { payload: { setId: "ee", title: hit.title, paragraphs: [], checklist: {} } } : null;
  });
  db.studioRoom.findUnique
    .mockReset()
    .mockImplementation(async ({ where }: { where: { id: string } }) =>
      ROOMS[where.id] ? { session: ROOMS[where.id] } : null,
    );
  // Not migrated yet by default: the events alone must still open the essay.
  db.iaEeDocument.findFirst.mockReset().mockRejectedValue(Object.assign(new Error("missing"), { code: "P2021" }));
});

describe("loadIaEeAction", () => {
  it("opens the pair's latest essay from an earlier lesson, not another student's newer one", async () => {
    const doc = await loadIaEeAction({ roomId: "room-B" });
    expect(doc?.title).toBe("Essay of student one");
  });

  it("prefers this room's own save", async () => {
    const doc = await loadIaEeAction({ roomId: "room-C" });
    expect(doc?.title).toBe("Essay of student two");
    // One event read: this room's own save was found, no carry-over search.
    expect(db.studioEvent.findFirst).toHaveBeenCalledTimes(1);
  });

  it("carries nothing over into a group class", async () => {
    expect(await loadIaEeAction({ roomId: "room-G" })).toBeNull();
    expect(db.studioEvent.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe("the stored document", () => {
  it("wins when it was edited between lessons, keeping tags on unchanged paragraphs", async () => {
    db.studioEvent.findFirst.mockResolvedValue({
      payload: {
        setId: "ee",
        title: "Old title",
        paragraphs: [{ id: "p1", version: 3, versionNonce: 1, text: "Intro", criterion: "A" }],
        checklist: { A: "drafted" },
      },
    });
    db.iaEeDocument.findFirst.mockResolvedValue({ id: "d1", title: "New title", body: "Intro\n\nAdded at home", updatedAt: new Date() });

    const doc = await loadIaEeAction({ roomId: "room-A" });
    expect(doc?.title).toBe("New title");
    expect(doc?.paragraphs.map((p) => [p.id, p.criterion])).toEqual([
      ["p1", "A"],
      [expect.stringMatching(/^txt-1-/), null],
    ]);
    expect(doc?.checklist).toEqual({ A: "drafted" });
    // Only the pair's own document is looked up.
    expect(db.iaEeDocument.findFirst.mock.calls[0]![0].where).toEqual({ tutorId: "tutor-1", studentId: "stu-1" });
  });
});

describe("restoreIaEeRevisionAction", () => {
  it("says why when the input is empty", async () => {
    expect(await restoreIaEeRevisionAction({ roomId: "room-A", revisionId: "" })).toEqual({
      ok: false,
      error: "Choose a draft to restore.",
    });
  });
});

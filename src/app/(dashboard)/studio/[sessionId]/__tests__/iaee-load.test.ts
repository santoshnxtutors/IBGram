import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The IA / EE document follows the tutor-and-student pair from lesson to
 * lesson — and only that pair. The pair is read from the room's class on the
 * server; nothing the client sends picks whose essay opens.
 */

type Payload = { setId: string; title: string; paragraphs: unknown[]; checklist: Record<string, string> };
type Save = { roomId: string; at: number; payload: Payload };
type Pair = { tutorId: string; studentId: string | null };

const essay = (title: string): Payload => ({ setId: "ee", title, paragraphs: [], checklist: {} });

let saves: Save[];

const ROOMS: Record<string, Pair> = {
  "room-A": { tutorId: "tutor-1", studentId: "stu-1" },
  "room-B": { tutorId: "tutor-1", studentId: "stu-1" },
  "room-C": { tutorId: "tutor-1", studentId: "stu-2" },
  // A third student's first class: nothing of theirs is kept anywhere.
  "room-D": { tutorId: "tutor-1", studentId: "stu-3" },
  "room-G": { tutorId: "tutor-1", studentId: null },
};

const DOCUMENTS = [
  { tutorId: "tutor-1", studentId: "stu-1", id: "d1", title: "Text of student one", body: "One", updatedAt: 1 },
  { tutorId: "tutor-1", studentId: "stu-2", id: "d2", title: "Text of student two", body: "Two", updatedAt: 2 },
];

const db = vi.hoisted(() => ({
  studioEvent: { findFirst: vi.fn() },
  studioRoom: { findUnique: vi.fn(), findMany: vi.fn() },
  iaEeDocument: { findFirst: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/seat", () => ({
  participantOf: vi.fn(async () => ({ userId: "u-1", role: "tutor", invisible: false })),
}));

const { loadIaEeAction, restoreIaEeRevisionAction } = await import("../iaee-actions");

const pairMatches = (row: Pair, pair: Pair) => row.tutorId === pair.tutorId && row.studentId === pair.studentId;
const documentsExist = () =>
  db.iaEeDocument.findFirst.mockImplementation(
    async ({ where }: { where: Pair }) =>
      DOCUMENTS.filter((row) => pairMatches(row, where)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null,
  );

beforeEach(() => {
  saves = [
    { roomId: "room-A", at: 1, payload: essay("Essay of student one") },
    // Newer, same tutor, a different student: must never be handed to stu-1.
    { roomId: "room-C", at: 2, payload: essay("Essay of student two") },
  ];
  db.studioEvent.findFirst
    .mockReset()
    .mockImplementation(async ({ where }: { where: { roomId?: string | { in: string[] }; kind: string } }) => {
      // Only a lookup by room can use the index. Without one, every save ever
      // made in any class is read to open one essay.
      if (!where.roomId) throw new Error("an event lookup that names no room");
      const rooms = typeof where.roomId === "string" ? [where.roomId] : where.roomId.in;
      return saves.filter((row) => rooms.includes(row.roomId)).sort((a, b) => b.at - a.at)[0] ?? null;
    });
  db.studioRoom.findUnique
    .mockReset()
    .mockImplementation(async ({ where }: { where: { id: string } }) =>
      ROOMS[where.id] ? { session: ROOMS[where.id] } : null,
    );
  db.studioRoom.findMany.mockReset().mockImplementation(async ({ where }: { where: { session: Pair } }) =>
    Object.entries(ROOMS)
      .filter(([, pair]) => pairMatches(pair, where.session))
      .map(([id]) => ({ id })),
  );
  // Not migrated yet by default: the events alone must still open the essay.
  db.iaEeDocument.findFirst.mockReset().mockRejectedValue(Object.assign(new Error("missing"), { code: "P2021" }));
});

describe("loadIaEeAction", () => {
  it("opens the pair's latest essay from an earlier lesson, not another student's newer one", async () => {
    const doc = await loadIaEeAction({ roomId: "room-B" });
    expect(doc?.title).toBe("Essay of student one");
  });

  it("does the same when the document table is there but this pair has no row in it yet", async () => {
    db.iaEeDocument.findFirst.mockResolvedValue(null);
    expect((await loadIaEeAction({ roomId: "room-B" }))?.title).toBe("Essay of student one");
  });

  it("looks for it only in the pair's own classes, and in so many of them at most", async () => {
    await loadIaEeAction({ roomId: "room-B" });
    const query = db.studioRoom.findMany.mock.calls[0]![0];
    expect(query.where).toEqual({ session: { tutorId: "tutor-1", studentId: "stu-1" } });
    expect(query.take).toBeGreaterThan(0);
    expect(db.studioEvent.findFirst.mock.calls[1]![0].where.roomId).toEqual({ in: ["room-A", "room-B"] });
  });

  it("prefers this room's own save", async () => {
    const doc = await loadIaEeAction({ roomId: "room-C" });
    expect(doc?.title).toBe("Essay of student two");
    // One event read: this room's own save was found, no carry-over search.
    expect(db.studioEvent.findFirst).toHaveBeenCalledTimes(1);
  });

  it("carries nothing over into a group class", async () => {
    documentsExist();
    expect(await loadIaEeAction({ roomId: "room-G" })).toBeNull();
    expect(db.studioEvent.findFirst).toHaveBeenCalledTimes(1);
    // With no single student there is no pair to look a document up by.
    expect(db.iaEeDocument.findFirst).not.toHaveBeenCalled();
  });
});

describe("the stored document", () => {
  it("is the pair's own, with another student of the same tutor's kept more recently", async () => {
    documentsExist();
    expect(await loadIaEeAction({ roomId: "room-B" })).toMatchObject({ title: "Text of student one", paragraphs: [{ text: "One" }] });
    expect(await loadIaEeAction({ roomId: "room-C" })).toMatchObject({ title: "Text of student two", paragraphs: [{ text: "Two" }] });
  });

  it("is nothing at all for a student who has written nothing, whatever the tutor's others have", async () => {
    documentsExist();
    expect(await loadIaEeAction({ roomId: "room-D" })).toBeNull();
  });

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

  // The document row is plain text. Opening a new lesson on it alone would
  // start the checklist again as an Extended Essay with nothing done, and the
  // next save would make that the record.
  it("opens in a new lesson with the guide, the tags and the checklist of the last one", async () => {
    db.iaEeDocument.findFirst.mockResolvedValue({ id: "d1", title: "Koch curves", body: "Intro", updatedAt: new Date() });
    saves.push({
      roomId: "room-A",
      at: 3,
      payload: {
        setId: "maths-ia",
        title: "Koch curves",
        paragraphs: [{ id: "p1", version: 3, versionNonce: 1, text: "Intro", criterion: "C" }],
        checklist: { C: "done" },
      },
    });
    expect(await loadIaEeAction({ roomId: "room-B" })).toMatchObject({
      setId: "maths-ia",
      paragraphs: [{ id: "p1", criterion: "C" }],
      checklist: { C: "done" },
    });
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

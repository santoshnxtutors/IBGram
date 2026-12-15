import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The lesson note's door, and the draft kept behind it. `note-actions.ts` kept
 * a private copy of the seat lookup that never read `removed`, so a tutor ops
 * had put out of a class could go on writing that class's note and its draft
 * into the record. And the draft, written every few seconds of typing and only
 * ever read for its newest text, is one row per room and tutor.
 */

type Row = { id: string; roomId: string; actorUserId: string; kind: string; payload: Record<string, unknown>; at: Date };
type Where = { roomId: string; kind: string; actorUserId?: string };

const db = vi.hoisted(() => ({
  seat: { userId: "tutor-1", role: "tutor", invisible: false, removed: false },
  endedAt: null as Date | null,
  note: null as Record<string, unknown> | null,
  events: [] as unknown[],
}));
const events = () => db.events as Row[];

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "tutor-1" })) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioRoom: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        sessionId: "sess-1",
        endedAt: db.endedAt,
        session: { subject: "Maths", scheduledAt: new Date(), durationMinutes: 60, studentId: "s-1", student: null },
      })),
    },
    tutor: { findFirst: vi.fn(async () => ({ id: "profile-1" })) },
    lessonNote: { findUnique: vi.fn(async () => db.note) },
    studioEvent: {
      create: vi.fn(async ({ data }: { data: Omit<Row, "id" | "at"> }) => {
        events().push({ id: `cuid-${events().length}`, at: new Date(), ...data });
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { id: string }; create: Omit<Row, "at">; update: Partial<Row> }) => {
        const row = events().find((kept) => kept.id === where.id);
        if (row) Object.assign(row, update);
        else events().push({ at: new Date(), ...create });
      }),
      findFirst: vi.fn(
        async ({ where }: { where: Where }) =>
          events()
            .filter(
              (row) =>
                row.roomId === where.roomId &&
                row.kind === where.kind &&
                (where.actorUserId === undefined || row.actorUserId === where.actorUserId),
            )
            .sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null,
      ),
    },
  },
}));
vi.mock("../../../tutor/_lib/t3-actions", () => ({ markAttendanceAction: vi.fn(), saveLessonNoteAction: vi.fn() }));

const { loadRoomNoteAction, saveNoteDraftAction } = await import("../note-actions");

const START = new Date("2026-12-15T10:00:00Z").getTime();
const at = (seconds: number) => vi.setSystemTime(START + seconds * 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  db.seat = { userId: "tutor-1", role: "tutor", invisible: false, removed: false };
  db.endedAt = null;
  db.note = null;
  db.events = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the note draft", () => {
  it("is written for the class's tutor, and says so", async () => {
    expect(await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors" })).toEqual({ ok: true });
    expect(db.events).toHaveLength(1);
  });

  it("is refused to a tutor ops removed from the class", async () => {
    db.seat.removed = true;
    expect(await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors" })).toEqual({ ok: false });
    expect(db.events).toEqual([]);
  });

  it("is one row however often it is saved, holding what was typed last", async () => {
    for (const [seconds, topics] of [[0, "Vec"], [3, "Vectors"], [6, "Vectors, dot product"]] as const) {
      at(seconds);
      await saveNoteDraftAction({ roomId: "room-1", topicsCovered: topics });
    }
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      roomId: "room-1",
      actorUserId: "tutor-1",
      kind: "note.draft",
      payload: { topicsCovered: "Vectors, dot product", homework: "", homeworkDue: "" },
    });

    await saveNoteDraftAction({ roomId: "room-2", topicsCovered: "Another class" });
    expect(events()).toHaveLength(2);
  });

  it("is each tutor's own when a class has had two", async () => {
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "From the first tutor" });
    at(60);
    db.seat.userId = "tutor-2";
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "From the second" });

    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({ topicsCovered: "From the second" });
    db.seat.userId = "tutor-1";
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({ topicsCovered: "From the first tutor" });
  });

  // The row is rewritten, so its time has to move with it: a draft older than
  // the saved note is ignored when the form opens.
  it("is picked up again when the tutor types on after saving the note", async () => {
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors" });
    at(10);
    db.note = { topicsCovered: "Vectors", homework: null, studentRating: null, privateNote: null, sharedWithParent: false, updatedAt: new Date() };
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({ topicsCovered: "Vectors", fromDraft: false });

    at(20);
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors, and the scalar product" });
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({
      topicsCovered: "Vectors, and the scalar product",
      fromDraft: true,
    });
  });

  it("is still kept once the class has ended", async () => {
    db.endedAt = new Date();
    expect(await saveNoteDraftAction({ roomId: "room-1", homework: "Ex 4B" })).toEqual({ ok: true });
    expect(db.events).toHaveLength(1);
  });

  it("reads a draft kept before there was one row per tutor, and leaves it as it was", async () => {
    const earlier: Row = {
      id: "cuid-earlier",
      roomId: "room-1",
      actorUserId: "tutor-1",
      kind: "note.draft",
      payload: { topicsCovered: "Typed yesterday", homework: "", homeworkDue: "" },
      at: new Date(START - 86_400_000),
    };
    db.events = [{ ...earlier }];
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({ topicsCovered: "Typed yesterday", fromDraft: true });

    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Typed today" });
    expect(await loadRoomNoteAction({ roomId: "room-1" })).toMatchObject({ topicsCovered: "Typed today" });
    expect(events().find((row) => row.id === "cuid-earlier")).toEqual(earlier);
  });

  it("does not claim to have kept a blank note", async () => {
    expect(await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "   ", homework: "" })).toEqual({ ok: false });
    expect(db.events).toEqual([]);
  });
});

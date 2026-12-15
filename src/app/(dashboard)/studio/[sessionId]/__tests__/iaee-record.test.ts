import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What saving the IA / EE leaves behind. The browser saves the whole document
 * every twenty seconds of typing, so a row per save is hundreds of full copies
 * a lesson, beside the same text in `IaEeDocument` and its history. Only the
 * newest is ever opened, so one per room is kept.
 */

type Event = { id: string; roomId: string; actorUserId: string; kind: string; payload: { paragraphs: Array<{ text: string }> }; at: Date };
type Revision = { id: string; documentId: string; body: string; authorUserId: string; createdAt: Date };

const db = vi.hoisted(() => ({
  seat: { userId: "tutor-1", role: "tutor", invisible: false },
  events: [] as Event[],
  document: null as { id: string; title: string; body: string } | null,
  revisions: [] as Revision[],
}));
const newest = <T,>(rows: T[], when: (row: T) => Date) => [...rows].sort((a, b) => when(b).getTime() - when(a).getTime())[0] ?? null;
const revise = (documentId: string, data: { body: string; authorUserId: string }) =>
  db.revisions.push({ id: `rev-${db.revisions.length + 1}`, documentId, createdAt: new Date(), ...data });

vi.mock("@/lib/studio/seat", () => ({ participantOf: vi.fn(async () => db.seat) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findUnique: async () => ({ session: { tutorId: "t-1", studentId: "s-1" } }),
      findMany: async () => [{ id: "room-1" }, { id: "room-2" }],
    },
    studioEvent: {
      create: async ({ data }: { data: Omit<Event, "id" | "at"> }) => {
        db.events.push({ id: `cuid-${db.events.length}`, at: new Date(), ...data });
      },
      upsert: async ({ where, create, update }: { where: { id: string }; create: Omit<Event, "at">; update: Partial<Event> }) => {
        const row = db.events.find((kept) => kept.id === where.id);
        if (row) Object.assign(row, update);
        else db.events.push({ at: new Date(), ...create });
      },
      findFirst: async ({ where }: { where: { roomId: string } }) =>
        newest(db.events.filter((row) => row.roomId === where.roomId), (row) => row.at),
    },
    iaEeDocument: {
      findFirst: async () => (db.document ? { ...db.document } : null),
      create: async ({ data }: { data: { title: string; body: string; revisions: { create: { body: string; authorUserId: string } } } }) => {
        db.document = { id: "doc-1", title: data.title, body: data.body };
        revise("doc-1", data.revisions.create);
        return { id: "doc-1" };
      },
      update: async ({ data }: { data: { title: string; body: string } }) => {
        Object.assign(db.document!, data);
      },
    },
    iaEeRevision: {
      findFirst: async ({ where }: { where: { id?: string } }) => {
        if (!where.id) return newest(db.revisions, (row) => row.createdAt);
        const found = db.revisions.find((row) => row.id === where.id);
        return found ? { body: found.body, document: { title: db.document!.title } } : null;
      },
      findMany: async () =>
        [...db.revisions].reverse().map((row) => ({ ...row, author: { firstName: row.authorUserId, lastName: null } })),
      create: async ({ data }: { data: { documentId: string; body: string; authorUserId: string } }) => revise(data.documentId, data),
      update: async ({ where, data }: { where: { id: string }; data: { body: string } }) => {
        Object.assign(db.revisions.find((row) => row.id === where.id)!, data);
      },
    },
  },
}));

const { listIaEeRevisionsAction, loadIaEeAction, restoreIaEeRevisionAction, saveIaEeAction } = await import("../iaee-actions");

const START = new Date("2026-12-15T10:00:00Z").getTime();
const at = (seconds: number) => vi.setSystemTime(START + seconds * 1000);

function save(text: string, { roomId = "room-1", by = "tutor-1" } = {}) {
  db.seat = { userId: by, role: by.startsWith("tutor") ? "tutor" : "student", invisible: false };
  return saveIaEeAction({
    roomId,
    setId: "maths-ia",
    title: "Koch curves",
    paragraphs: [{ id: "p1", version: 1, versionNonce: 1, text, criterion: "C" }],
    checklist: { C: "drafted" },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  db.events = [];
  db.document = null;
  db.revisions = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("saving the document", () => {
  it("keeps one copy per room: the newest, with who saved it and when", async () => {
    expect(await save("The")).toEqual({ ok: true });
    at(20);
    await save("The coast");
    at(40);
    await save("The coast of Britain", { by: "student-1" });

    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({
      roomId: "room-1",
      kind: "iaee.save",
      actorUserId: "student-1",
      payload: { setId: "maths-ia", paragraphs: [{ text: "The coast of Britain" }], checklist: { C: "drafted" } },
      at: new Date(START + 40_000),
    });

    // The next lesson's room has its own, and the first one's stays as it was.
    at(86_400);
    await save("The coast of Britain is", { roomId: "room-2" });
    expect(db.events.map((row) => [row.roomId, row.payload.paragraphs[0]!.text])).toEqual([
      ["room-1", "The coast of Britain"],
      ["room-2", "The coast of Britain is"],
    ]);
  });

  it("wins over the copies saved the old way, and leaves them where they are", async () => {
    const old = { id: "cuid-old", roomId: "room-1", actorUserId: "tutor-1", kind: "iaee.save", at: new Date(START - 60_000) };
    const payload = { setId: "ee", title: "Koch curves", paragraphs: [{ id: "p1", version: 1, versionNonce: 1, text: "Old", criterion: "A" }], checklist: {} };
    db.events = [{ ...old, payload }];

    await save("New");
    expect(db.events.find((row) => row.id === "cuid-old")).toEqual({ ...old, payload });
    expect(await loadIaEeAction({ roomId: "room-1" })).toMatchObject({ setId: "maths-ia", paragraphs: [{ text: "New", criterion: "C" }] });
  });

  it("still keeps every author's draft in the history, and puts one back", async () => {
    await save("Tutor's outline");
    at(20);
    await save("Student's draft", { by: "student-1" });

    const history = await listIaEeRevisionsAction({ roomId: "room-1" });
    expect(history.map((row) => [row.author, row.preview])).toEqual([
      ["student-1", "Student's draft"],
      ["tutor-1", "Tutor's outline"],
    ]);

    db.seat = { userId: "tutor-1", role: "tutor", invisible: false };
    at(40);
    expect(await restoreIaEeRevisionAction({ roomId: "room-1", revisionId: history[1]!.id })).toEqual({
      ok: true,
      title: "Koch curves",
      body: "Tutor's outline",
    });
    expect((await loadIaEeAction({ roomId: "room-1" }))?.paragraphs.map((row) => row.text)).toEqual(["Tutor's outline"]);
    // The restore is its own entry: nothing that was written is lost by it.
    expect((await listIaEeRevisionsAction({ roomId: "room-1" })).map((row) => row.preview)).toEqual([
      "Tutor's outline",
      "Student's draft",
      "Tutor's outline",
    ]);
  });
});

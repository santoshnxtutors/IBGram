/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TutorScope } from "../t3-data";

/**
 * The note a tutor began in the classroom and never saved.
 *
 * The classroom autosaves the topics, the homework and its date as a
 * `note.draft` row, and only the classroom's own form read it back. A tutor who
 * ended the class without pressing Save found the note desk blank: the write-up
 * was in the database and nothing opened it. The desk now starts that tutor's
 * form from it — theirs alone, only when it says something the saved note does
 * not, and nothing is sent until they save.
 */

type Room = { id: string; sessionId: string; endedAt: Date | null };
type Draft = { roomId: string; kind: string; actorUserId: string; payload: unknown; at: Date };
type RoomQuery = { where: { sessionId: { in: string[] } } };
type DraftQuery = { where: { roomId: { in: string[] }; kind?: string; actorUserId?: string } };

const db = vi.hoisted(() => ({
  classes: [] as unknown[],
  rooms: [] as unknown[],
  events: [] as unknown[],
  teachingSession: { findMany: vi.fn() },
  studioRoom: { findMany: vi.fn() },
  studioEvent: { findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/doubts", () => ({ doubtsForSessions: vi.fn(async () => new Map()), homeworkFrom: () => "" }));

const { loadNoteDesk } = await import("../t3-data");

const scope: TutorScope = {
  tutorId: "t-1",
  userId: "user-t",
  displayName: "Priya Menon",
  timezone: "Asia/Kolkata",
  currency: "INR",
  hourlyRate: null,
};

const NOW = new Date("2026-12-15T12:00:00Z");
const at = (clock: string) => new Date(`2026-12-15T${clock}:00Z`);

/** A class taught from 10:00 to 11:00, marked taught. */
const klass = (over: Record<string, unknown> = {}) => ({
  id: "s-1",
  subject: "Physics HL",
  status: "completed",
  mode: "online",
  scheduledAt: at("10:00"),
  durationMinutes: 60,
  studentId: "u-1",
  meetLink: null,
  packageId: null,
  bookingId: null,
  student: { firstName: "Asha", lastName: "Rao", username: "asha" },
  tutor: { hourlyRate: null, currency: "INR" },
  package: null,
  attendance: [],
  lessonNotes: [],
  ...over,
});

/** Saved at 10:50, homework due by the end of 20 December where the tutor is. */
const saved = (over: Record<string, unknown> = {}) => ({
  id: "n-1",
  tutorId: "t-1",
  topicsCovered: "Projectile motion.",
  homework: "Paper 2, questions 4 to 7.",
  studentRating: 4,
  privateNote: "Drops the sign on the vertical component.",
  sharedWithParent: true,
  updatedAt: at("10:50"),
  homeworkRows: [{ dueAt: new Date("2026-12-20T18:29:00.000Z") }],
  ...over,
});

/** The class's room, closed at 10:58. */
const room = (endedAt: Date | null = at("10:58")): Room => ({ id: "room-1", sessionId: "s-1", endedAt });

/** Typed in that room at 10:55, by this tutor. */
const typed = (payload: Record<string, unknown>, over: Partial<Draft> = {}): Draft => ({
  roomId: "room-1",
  kind: "note.draft",
  actorUserId: "user-t",
  payload,
  at: at("10:55"),
  ...over,
});

const WORDS = { topicsCovered: "Projectile motion, and drag.", homework: "Paper 2, questions 4 to 9.", homeworkDue: "2026-12-22" };

async function desk() {
  const loaded = await loadNoteDesk(scope, NOW);
  if (loaded === "migration-pending") throw new Error("expected the desk to load");
  return loaded;
}

beforeEach(() => {
  db.classes = [klass()];
  db.rooms = [room()];
  db.events = [];
  db.teachingSession.findMany.mockReset().mockImplementation(async () => db.classes);
  db.studioRoom.findMany.mockReset().mockImplementation(async ({ where }: RoomQuery) =>
    (db.rooms as Room[]).filter((kept) => where.sessionId.in.includes(kept.sessionId)),
  );
  // As the database answers: these rooms, newest first, and only the kind and
  // the person asked for. A filter left out of the query matches every row.
  db.studioEvent.findMany.mockReset().mockImplementation(async ({ where }: DraftQuery) =>
    (db.events as Draft[])
      .filter(
        (row) =>
          where.roomId.in.includes(row.roomId) &&
          (where.kind === undefined || row.kind === where.kind) &&
          (where.actorUserId === undefined || row.actorUserId === where.actorUserId),
      )
      .sort((a, b) => b.at.getTime() - a.at.getTime()),
  );
});

describe("a note begun in the classroom, on the note desk", () => {
  it("is what the form starts from when the class has no saved note", async () => {
    db.events = [typed(WORDS)];

    const { awaiting } = await desk();
    expect(awaiting).toHaveLength(1);
    expect(awaiting[0]!.draft).toEqual(WORDS);
    expect(awaiting[0]!.note).toBeNull();
  });

  it("is never somebody else's: another person's typing in the same room is not offered", async () => {
    db.events = [typed(WORDS, { actorUserId: "user-other" })];

    const { awaiting } = await desk();
    expect(awaiting[0]!.draft ?? null).toBeNull();
  });

  it("is still found under what the tutor did in the room after typing it, such as keeping a recap", async () => {
    db.events = [typed(WORDS), typed({ body: "Asha Rao, Physics HL." }, { kind: "recap.saved", at: at("10:57") })];

    expect((await desk()).awaiting[0]!.draft).toEqual(WORDS);
  });

  it("goes over a saved note it is newer than, and leaves what it does not say as saved", async () => {
    db.classes = [klass({ lessonNotes: [saved()] })];
    db.events = [typed({ topicsCovered: "Projectile motion, and drag.", homework: "", homeworkDue: "" })];

    const { written } = await desk();
    expect(written[0]!.draft).toEqual({
      topicsCovered: "Projectile motion, and drag.",
      homework: "Paper 2, questions 4 to 7.",
      homeworkDue: "2026-12-20",
    });
    // The saved note is still the saved note: the draft sits beside it.
    expect(written[0]!.note).toMatchObject({ topicsCovered: "Projectile motion.", sharedWithParent: true });
  });

  it("is not offered when the saved note already says the same, as after a Save its last autosave overtook", async () => {
    db.classes = [klass({ lessonNotes: [saved()] })];
    db.events = [typed({ topicsCovered: "Projectile motion.", homework: "Paper 2, questions 4 to 7.", homeworkDue: "2026-12-20" })];

    expect((await desk()).written[0]!.draft ?? null).toBeNull();
  });

  it("is not offered once the note has been saved after it", async () => {
    db.classes = [klass({ lessonNotes: [saved()] })];
    db.events = [typed(WORDS, { at: at("10:40") })];

    expect((await desk()).written[0]!.draft ?? null).toBeNull();
  });

  it("is the newest one, for a class from when every few seconds of typing was its own row", async () => {
    db.events = [typed({ topicsCovered: "Proj" }, { at: at("10:52") }), typed(WORDS), typed({ topicsCovered: "Projectile" }, { at: at("10:53") })];

    expect((await desk()).awaiting[0]!.draft).toEqual(WORDS);
  });

  it("puts the class on the desk as soon as its room has closed, marked taught or not", async () => {
    // Ended early and the register not confirmed: the tutor goes looking for the write-up now.
    db.classes = [klass({ status: "scheduled", scheduledAt: at("11:30") })];
    db.rooms = [room(at("11:55"))];
    db.events = [typed(WORDS, { at: at("11:50") })];
    expect((await desk()).awaiting.map((row) => row.session.id)).toEqual(["s-1"]);

    // While the room is still open the classroom's own form holds it.
    db.rooms = [room(null)];
    expect((await desk()).awaiting).toEqual([]);

    // And with nothing typed, the desk lists what it always did.
    db.events = [];
    expect((await desk()).awaiting).toEqual([]);
  });

  it("does not stop the desk loading where the Studio tables are not there", async () => {
    db.studioEvent.findMany.mockRejectedValue(Object.assign(new Error("no such table"), { code: "P2021" }));

    const { awaiting } = await desk();
    expect(awaiting).toHaveLength(1);
    expect(awaiting[0]!.draft ?? null).toBeNull();
  });
});

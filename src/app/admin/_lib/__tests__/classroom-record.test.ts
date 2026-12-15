import { beforeEach, describe, expect, it, vi } from "vitest";

import { WHISPER_PAGE_LIMIT } from "@/lib/studio/whisper";

/**
 * The classroom record on /admin/sessions/[sessionId]: dispute evidence that
 * never carries a lesson's content. Pinned here: payloads are never selected,
 * an invisible observer is counted and not named, connected time comes from
 * the media server or says it was not measured, and whisper text is returned
 * only after its read was logged.
 */

const T0 = new Date(Date.UTC(2026, 11, 8, 10, 0));
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

const db = vi.hoisted(() => ({
  room: null as null | Record<string, unknown>,
  events: [] as Array<{ id: string; roomId: string; kind: string; actorUserId: string | null; at: Date; payload: Record<string, unknown> }>,
  logged: true,
}));
const recordAccess = vi.hoisted(() => vi.fn(async () => db.logged));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: { findUnique: vi.fn(async () => db.room) },
    studioEvent: {
      findMany: vi.fn(
        async ({
          where,
          orderBy,
          take,
          select,
        }: {
          where: { roomId: string | { in: string[] }; kind?: string | { in: string[] } };
          orderBy: { at: "asc" | "desc" };
          take: number;
          select: Record<string, boolean>;
        }) =>
          db.events
            .filter((row) => (typeof where.roomId === "string" ? row.roomId === where.roomId : where.roomId.in.includes(row.roomId)))
            .filter((row) =>
              where.kind === undefined ? true : typeof where.kind === "string" ? row.kind === where.kind : where.kind.in.includes(row.kind),
            )
            // The order and the page size too, so a read that is cut short is cut where it would be.
            .sort((a, b) => (a.at.getTime() - b.at.getTime()) * (orderBy.at === "asc" ? 1 : -1))
            .slice(0, take)
            // Hand back only what was selected, as Prisma would.
            .map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof typeof row]]))),
      ),
      count: vi.fn(async ({ where }: { where: { roomId: string; kind?: string } }) =>
        db.events.filter((row) => row.roomId === where.roomId && (where.kind === undefined || row.kind === where.kind)).length,
      ),
    },
  },
}));
vi.mock("@/lib/studio/join", () => ({ endStudio: vi.fn() }));
vi.mock("@/lib/studio/provider", () => ({ providerStatus: () => ({ configured: true, message: "" }) }));
vi.mock("../access", () => ({ isMissingTableError: () => false }));
vi.mock("../sessions", () => ({ isMissingColumnError: () => false }));
vi.mock("../audit", () => ({ recordAccess }));
vi.mock("../threads", () => ({ isPlaceholderUserId: (id: string) => id.startsWith("env:") }));

const { loadClassroomRecord, readClassroomWhispers } = await import("../studio");

const seat = (userId: string, role: string, over: Record<string, unknown> = {}) => ({
  userId,
  role,
  invisible: false,
  joinedAt: at(0),
  leftAt: at(60),
  rejoinCount: 0,
  user: { firstName: userId === "tutor-1" ? "Asha" : "Riya", lastName: null, username: null },
  ...over,
});
const event = (kind: string, actorUserId: string | null, minute: number, payload: Record<string, unknown> = {}) => ({
  id: `${kind}-${minute}`,
  roomId: "room-1",
  kind,
  actorUserId,
  at: at(minute),
  payload,
});

beforeEach(() => {
  db.room = {
    id: "room-1",
    status: "ended",
    openedAt: at(-5),
    endedAt: at(60),
    participants: [
      seat("tutor-1", "tutor"),
      seat("student-1", "student", { rejoinCount: 2 }),
      seat("staff-1", "staff", { invisible: true, user: { firstName: "Ops", lastName: "Person", username: null } }),
    ],
  };
  db.events = [];
  db.logged = true;
  recordAccess.mockClear();
});

describe("the classroom record", () => {
  it("says so when the class never had a Studio room", async () => {
    db.room = null;
    expect(await loadClassroomRecord("sess-1", at(90))).toEqual({ state: "none" });
  });

  it("lists the visible seats with their reconnects, and counts the observer without naming them", async () => {
    const record = await loadClassroomRecord("sess-1", at(90));
    if (record.state !== "ok") throw new Error(record.state);

    expect(record.seats.map((s) => [s.name, s.role, s.rejoinCount])).toEqual([
      ["Asha", "tutor", 0],
      ["Riya", "student", 2],
    ]);
    expect(record.observerCount).toBe(1);
    expect(JSON.stringify(record)).not.toContain("Ops Person");
  });

  it("gives connected minutes from the media server, up to the class's end, and none for an unreported seat", async () => {
    db.events = [
      event("presence.joined", "student-1", 0, { sid: "a", eventId: "e1" }),
      event("presence.left", "student-1", 20, { sid: "a", eventId: "e2" }),
      // Never closed by a leave: counted up to the room's end, not to now.
      event("presence.joined", "student-1", 40, { sid: "b", eventId: "e3" }),
    ];
    const record = await loadClassroomRecord("sess-1", at(300));
    if (record.state !== "ok") throw new Error(record.state);

    expect(record.seats.find((s) => s.role === "student")?.connectedMinutes).toBe(40);
    expect(record.seats.find((s) => s.role === "tutor")?.connectedMinutes).toBeNull();
  });

  it("tells the timeline as kind, actor and time — never a payload", async () => {
    db.events = [
      event("board.snapshot", "tutor-1", 10, { elements: [{ id: "stroke" }] }),
      event("chat", "student-1", 11, { text: "my mum is shouting" }),
      event("whisper", "staff-1", 12, { body: "On it.", from: "staff" }),
      event("presence.room_finished", null, 61, { eventId: "rf" }),
    ];
    const record = await loadClassroomRecord("sess-1", at(90));
    if (record.state !== "ok") throw new Error(record.state);

    expect(record.events.map((e) => [e.kind, e.actor])).toEqual([
      ["board.snapshot", "Asha (tutor)"],
      ["chat", "Riya (student)"],
      ["whisper", "Team observer"],
      ["presence.room_finished", "The system"],
    ]);
    expect(record.whisperCount).toBe(1);
    const text = JSON.stringify(record);
    for (const secret of ["stroke", "my mum is shouting", "On it."]) expect(text).not.toContain(secret);
  });
});

describe("reading the whispers", () => {
  const reader = { userId: "staff-1", staffId: "st-1", username: "ops" };

  it("logs the read before returning the text, filed where the wall counts reads", async () => {
    db.events = [event("whisper", "tutor-1", 5, { body: "Wrong paper.", from: "tutor" })];
    const lines = await readClassroomWhispers("room-1", reader);

    expect(lines?.map((line) => [line.from, line.body])).toEqual([["tutor", "Wrong paper."]]);
    expect(recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "thread.read",
        outcome: "ok",
        userId: "staff-1",
        meta: expect.objectContaining({ surface: "studio.whisper", roomId: "room-1", via: "admin.session" }),
      }),
    );
  });

  it("shows the newest of a long class's whispers, oldest of them first", async () => {
    // Five more than one read holds, a minute apart.
    db.events = Array.from({ length: WHISPER_PAGE_LIMIT + 5 }, (_, minute) =>
      event("whisper", "tutor-1", minute, { body: `Line ${minute}`, from: "tutor" }),
    );
    const lines = (await readClassroomWhispers("room-1", reader)) ?? [];

    expect(lines).toHaveLength(WHISPER_PAGE_LIMIT);
    expect(lines[0]?.body).toBe("Line 5");
    expect(lines.at(-1)?.body).toBe(`Line ${WHISPER_PAGE_LIMIT + 4}`);
  });

  it("returns nothing when the read could not be logged", async () => {
    db.logged = false;
    db.events = [event("whisper", "tutor-1", 5, { body: "Wrong paper.", from: "tutor" })];

    expect(await readClassroomWhispers("room-1", reader)).toBeNull();
  });
});

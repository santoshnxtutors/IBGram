import { beforeEach, describe, expect, it, vi } from "vitest";

import { tutorIsAbsent } from "../absent-rule";
import { connection, matches, type PresenceRow } from "./sweep-fakes";

const START = new Date("2026-12-07T10:00:00Z");
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);
const session = (over: Partial<Parameters<typeof tutorIsAbsent>[0]> = {}) => ({
  status: "scheduled",
  mode: "online",
  scheduledAt: START,
  tutorSeenAt: null,
  ...over,
});

type Class = {
  id: string;
  subject: string;
  status: string;
  mode: string;
  studentId: string;
  tutor: { userId: string };
  scheduledAt: Date;
  studioRoom: null | {
    id: string;
    participants: Array<{ userId: string; role: string; joinedAt: Date | null; leftAt: Date | null }>;
  };
};

const db = vi.hoisted(() => ({
  classes: [] as Class[],
  /** LiveKit's account of who connected, as the webhook keeps it. */
  presence: [] as PresenceRow[],
  /** Whether the last class anybody was let into has a connection on record. */
  webhook: true,
  items: [] as Array<Record<string, unknown>>,
  logged: [] as Array<Record<string, unknown>>,
  notMigrated: false,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    teachingSession: {
      // The filter, the order and the page size, as Postgres applies them.
      findMany: vi.fn(async ({ where, take }: { where: object; take: number }) => {
        if (db.notMigrated) throw Object.assign(new Error("relation does not exist"), { code: "P2021" });
        return db.classes
          .filter((row) => matches(row, where))
          .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime() || (a.id < b.id ? -1 : 1))
          .slice(0, take);
      }),
    },
    studioEvent: {
      findMany: vi.fn(async ({ where }: { where: object }) => db.presence.filter((row) => matches(row, where))),
      findFirst: vi.fn(async () => ({ room: { events: db.webhook ? [{ id: "joined" }] : [] } })),
    },
    workItem: {
      findMany: vi.fn(async ({ where }: { where: { subjectId: { in: string[] } } }) =>
        db.items.filter((item) => where.subjectId.in.includes(item.subjectId as string)),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        // `createdAt` is the database's clock: no class here is raised before five past.
        db.items.push({ createdAt: at(5), ...data });
        return data;
      }),
    },
    eventLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.logged.push(data);
        return data;
      }),
    },
  },
}));
vi.mock("../provision", () => ({
  isStudioNotMigrated: (error: unknown) => (error as { code?: string }).code === "P2021",
}));
vi.mock("../join", () => ({ endStudio: vi.fn() }));

const { escalateAbsentTutors } = await import("../absent-tutor");
const { prisma } = await import("@/lib/db");

const empty = (id: string, minute = 0): Class => ({
  id,
  subject: "Physics HL",
  status: "scheduled",
  mode: "online",
  studentId: "student-1",
  tutor: { userId: "tutor-1" },
  scheduledAt: at(minute),
  studioRoom: null,
});
/** `count` classes starting together, as lessons do on the hour. */
const emptyTogether = (count: number) => Array.from({ length: count }, (_, i) => empty(`c${String(i).padStart(3, "0")}`));
/** A class whose tutor opened the page at eight minutes to: the seat says so, whether or not they went in. */
const opened = (id: string, leftAt: Date | null = null): Class => ({
  ...empty(id),
  studioRoom: { id, participants: [{ userId: "tutor-1", role: "tutor", joinedAt: at(-8), leftAt }] },
});
const raisedFor = () => db.items.map((item) => item.subjectId);

beforeEach(() => {
  db.classes = [];
  db.presence = [];
  db.webhook = true;
  db.items = [];
  db.logged = [];
  db.notMigrated = false;
  vi.mocked(prisma.teachingSession.findMany).mockClear();
});

describe("who counts as an absent tutor", () => {
  it("is absent five minutes after the start with no arrival", () => {
    expect(tutorIsAbsent(session(), at(5))).toBe(true);
  });

  it("is not absent yet at four minutes", () => {
    expect(tutorIsAbsent(session(), at(4))).toBe(false);
  });

  it("is not absent once they have been in since the start, even if they are out again", () => {
    expect(tutorIsAbsent(session({ tutorSeenAt: at(3) }), at(20))).toBe(false);
  });

  it("is absent when they were last in before the start", () => {
    expect(tutorIsAbsent(session({ tutorSeenAt: at(-2) }), at(5))).toBe(true);
  });

  it("is not absent for a cancelled or in-person class", () => {
    expect(tutorIsAbsent(session({ status: "cancelled" }), at(10))).toBe(false);
    expect(tutorIsAbsent(session({ mode: "in-person" }), at(10))).toBe(false);
  });

  it("stops escalating an hour after the start", () => {
    expect(tutorIsAbsent(session(), at(61))).toBe(false);
  });
});

describe("escalateAbsentTutors", () => {
  it("raises one problem per class, and leaves alone one the student already reported", async () => {
    db.classes = [empty("sess-1"), empty("sess-2")];
    db.items = [{ type: "problem", subjectType: "TeachingSession", subjectId: "sess-2", createdAt: at(4) }];

    expect(await escalateAbsentTutors(at(10))).toBe(1);
    expect(db.items.at(-1)).toMatchObject({
      type: "problem",
      title: "Tutor not in the classroom — Physics HL",
      subjectType: "TeachingSession",
      subjectId: "sess-1",
      priority: 1,
      status: "open",
    });
    expect(db.logged).toEqual([expect.objectContaining({ type: "session.tutor_absent_auto", subjectId: "sess-1" })]);

    expect(await escalateAbsentTutors(at(15))).toBe(0);
  });

  it("is not put off by a problem from before the start", async () => {
    // "The help desk is closed", sent five minutes early; and the alarm from the day the class was moved from.
    db.classes = [empty("desk-closed"), empty("moved")];
    db.items = [
      { subjectId: "desk-closed", createdAt: at(-5) },
      { subjectId: "moved", createdAt: at(-2 * 24 * 60) },
    ];

    expect(await escalateAbsentTutors(at(10))).toBe(2);
    expect(await escalateAbsentTutors(at(15))).toBe(0);
  });

  it("raises a tutor who has the page open and never went in", async () => {
    db.classes = [opened("on-the-page"), opened("in-the-room")];
    db.presence = connection("in-the-room", at(-5));

    expect(await escalateAbsentTutors(at(5))).toBe(1);
    expect(raisedFor()).toEqual(["on-the-page"]);
  });

  it("counts a tutor who was in after the start, and not one who was only in before it", async () => {
    db.classes = [opened("out-before"), opened("out-after")];
    db.presence = [...connection("out-before", at(-8), at(-2)), ...connection("out-after", at(-8), at(4))];

    expect(await escalateAbsentTutors(at(10))).toBe(1);
    expect(raisedFor()).toEqual(["out-before"]);
  });

  it("goes by the page alone while LiveKit's webhook is reporting nothing", async () => {
    db.webhook = false;
    db.classes = [opened("on-the-page"), opened("pressed-leave", at(-2)), empty("never-opened")];

    expect(await escalateAbsentTutors(at(10))).toBe(2);
    expect(raisedFor()).toEqual(["never-opened", "pressed-leave"]);
  });

  it("still reaches a new empty classroom behind more open alarms than one read holds", async () => {
    const known = emptyTogether(120);
    db.items = known.map((row) => ({ subjectId: row.id, createdAt: at(5) }));
    // One that started with them and sorts last, and one that started later.
    db.classes = [...known, empty("z-same-hour"), empty("a-later", 20)];

    expect(await escalateAbsentTutors(at(30))).toBe(2);
    expect(raisedFor().slice(120)).toEqual(["z-same-hour", "a-later"]);
  });

  it("raises a page's worth a tick, and the next tick carries on from there", async () => {
    db.classes = emptyTogether(130);

    expect(await escalateAbsentTutors(at(10))).toBe(50);
    expect(await escalateAbsentTutors(at(15))).toBe(50);
    expect(await escalateAbsentTutors(at(20))).toBe(30);
    expect(new Set(raisedFor()).size).toBe(130);
    expect(db.items).toHaveLength(130);
  });

  it("asks once, and only once, on a tick with nobody missing", async () => {
    expect(await escalateAbsentTutors(at(10))).toBe(0);
    expect(prisma.teachingSession.findMany).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a database without the Studio tables", async () => {
    db.notMigrated = true;
    expect(await escalateAbsentTutors(at(10))).toBe(0);
  });
});

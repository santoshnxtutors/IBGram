import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Who the tutor's "New chat" picker offers.
 *
 * It read `DemoBooking` and nothing else, so the students a tutor was actually
 * paid to teach were missing unless they had once booked a trial as well. Both
 * lanes that create those students do open a chat, but best-effort: an admin
 * assignment skips it outright while the tutor has no login, and checkout
 * writes a thread and no package. Either way the tutor needed the family's
 * email address to reach their own student.
 *
 * The second trap is the id space, and it fails the same way — silently.
 * `DemoBooking` and `Conversation` key the tutor by User id; `TuitionPackage`
 * and `TeachingSession` by Tutor id. A login id passed straight into a
 * Tutor-keyed `where` type-checks, returns no rows, and reads as "this tutor
 * has no package students", which is the original bug all over again.
 */

type Where = Record<string, unknown>;

const db = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  where: {} as Record<string, Where>,
}));

vi.mock("@/lib/db", () => {
  const model = (name: string) => ({
    findMany: async (args: { where: Where }) => {
      db.where[name] = args.where;
      return db.rows[name] ?? [];
    },
  });
  const prisma = {
    tuitionPackage: model("tuitionPackage"),
    teachingSession: model("teachingSession"),
    demoBooking: model("demoBooking"),
    conversation: model("conversation"),
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn() }));
vi.mock("@/lib/chat/presence", () => ({ markSeen: vi.fn(), presenceOf: vi.fn() }));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/google-calendar", () => ({ createDemoMeeting: vi.fn() }));
vi.mock("@/lib/uploads", () => ({ storeUpload: vi.fn() }));

const { listTutorContacts } = await import("../service");

const person = (id: string, firstName: string) => ({
  id,
  firstName,
  lastName: null,
  email: `${id}@example.com`,
  avatarUrl: null,
});

beforeEach(() => {
  db.rows = {};
  db.where = {};
});

describe("listTutorContacts", () => {
  it("offers the students a demo-only list missed", async () => {
    // Assigned by operations while the tutor had no login: a package, no thread.
    db.rows.tuitionPackage = [{ subject: "Physics HL", student: person("u-asha", "Asha") }];
    // A one-off class an operator scheduled, with no package behind it.
    db.rows.teachingSession = [{ studentId: "u-bilal", subject: "Chemistry SL", student: person("u-bilal", "Bilal") }];
    // Paid at checkout: a permanent thread, and neither a package nor a demo.
    db.rows.conversation = [{ id: "c-chen", studentId: "u-chen", permanent: true, student: person("u-chen", "Chen") }];

    const contacts = await listTutorContacts("u-tutor");

    expect(contacts.map((c) => [c.id, c.subject, c.conversationId])).toEqual([
      ["u-asha", "Physics HL", null],
      ["u-bilal", "Chemistry SL", null],
      // No subject rather than a guessed one: a thread does not say what is taught.
      ["u-chen", null, "c-chen"],
    ]);
  });

  it("lists a student once, under what they are taught now, with their thread", async () => {
    // Dev trialled Physics and was then assigned Maths. Esha has only had the demo.
    db.rows.tuitionPackage = [{ subject: "Maths AA HL", student: person("u-dev", "Dev") }];
    db.rows.teachingSession = [{ studentId: "u-dev", subject: "Maths AA HL", student: person("u-dev", "Dev") }];
    db.rows.demoBooking = [
      { subject: "Physics", scheduledAt: new Date("2026-09-01T10:00:00.000Z"), student: person("u-dev", "Dev") },
      { subject: "English", scheduledAt: new Date("2026-08-01T10:00:00.000Z"), student: person("u-esha", "Esha") },
    ];
    db.rows.conversation = [{ id: "c-dev", studentId: "u-dev", permanent: false, student: person("u-dev", "Dev") }];

    const contacts = await listTutorContacts("u-tutor");

    // One row per student, or the picker shows Dev four times.
    expect(contacts.map((c) => c.id)).toEqual(["u-dev", "u-esha"]);
    // The package wins the subject: the trial was Physics, the lessons are Maths.
    // And "Open", not "Start", because a thread already exists.
    expect(contacts[0]).toMatchObject({ subject: "Maths AA HL", conversationId: "c-dev" });
    // A student known only from a demo is still offered, exactly as before.
    expect(contacts[1]).toMatchObject({ name: "Esha", subject: "English", conversationId: null });
  });

  it("reads packages and classes by the Tutor behind the login, never by the login id", async () => {
    await listTutorContacts("u-tutor");

    for (const name of ["tuitionPackage", "teachingSession"]) {
      expect(db.where[name]?.tutorId, `${name} compared a User id with a Tutor id`).toBeUndefined();
      // The same lookup `startClass` makes, so a soft-deleted profile has no roster here either.
      expect(db.where[name]?.tutor, `${name} is not scoped to this tutor`).toEqual({ userId: "u-tutor", deletedAt: null });
    }
    // These two really are keyed by the login, and must stay that way.
    expect(db.where.demoBooking).toMatchObject({ tutorId: "u-tutor" });
    expect(db.where.conversation).toMatchObject({ tutorId: "u-tutor" });
  });

  it("offers only students the tutor has: accepted demos and paid threads, not requests or bare threads", async () => {
    // Farah opened a free thread and never booked; nothing else links her.
    db.rows.conversation = [{ id: "c-farah", studentId: "u-farah", permanent: false, student: person("u-farah", "Farah") }];

    expect(await listTutorContacts("u-tutor")).toEqual([]);
    // A pending or declined demo request is not a student of this tutor yet.
    expect(db.where.demoBooking).toMatchObject({ status: { in: ["confirmed", "completed", "no_show"] } });
  });
});

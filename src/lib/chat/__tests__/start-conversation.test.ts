import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor opening a chat with a student, and what the contact panel then shows.
 *
 * Signing up as a tutor is open to anyone, and the only check here was the
 * account type that signup sets. So any new account could open a thread with
 * any student by email, and the panel then handed over the child's phone,
 * school, city and parent's name. Three different refusals also told the
 * caller whether an email belonged to a student.
 *
 *   1. Only a tutor staff have approved opens a chat, and nothing is written
 *      for anyone else.
 *   2. Every "not this student" is the same sentence, a block included.
 *   3. The private profile waits for a booking or a payment: a thread alone
 *      is not one. The student's email is never in it.
 *   4. Approval is not enough: the tutor must already have this student — an
 *      accepted demo, a package, a class, a booked proposal or a paid thread.
 */

type Where = Record<string, unknown>;
type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  tutors: [] as Row[],
  users: [] as Row[],
  blocks: [] as Array<{ blockerId: string; blockedId: string }>,
  conversation: null as Row | null,
  bookings: [] as Row[],
  profile: null as Row | null,
  upserts: 0,
  classes: 0,
  /** The one relationship source that has a row, if any (`tutorHasStudent`). */
  linked: null as string | null,
}));

const related = (model: string) => (db.linked === model ? { id: `${model}-1` } : null);
const matches = (row: Row, where: Where) => Object.entries(where).every(([key, value]) => row[key] === value);

vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: { findFirst: async ({ where }: { where: Where }) => db.tutors.find((t) => matches(t, where)) ?? null },
    user: {
      // What the code before this fix asked: the account type signup sets.
      findUnique: async ({ where }: { where: Where }) => db.users.find((u) => u.id === where.id) ?? null,
      findFirst: async ({ where }: { where: Where }) => db.users.find((u) => matches(u, where)) ?? null,
    },
    userBlock: {
      findUnique: async ({ where }: { where: { blockerId_blockedId: { blockerId: string; blockedId: string } } }) =>
        db.blocks.some(
          (b) =>
            b.blockerId === where.blockerId_blockedId.blockerId && b.blockedId === where.blockerId_blockedId.blockedId,
        )
          ? { id: "block-1" }
          : null,
    },
    conversation: {
      upsert: async ({ create }: { create: Row }) => {
        db.upserts += 1;
        return { id: "c-new", status: "active", ...create };
      },
      findUnique: async () => db.conversation,
      findFirst: async () => related("conversation"),
    },
    demoBooking: { findMany: async () => db.bookings, findFirst: async () => related("demoBooking") },
    teachingSession: {
      findFirst: async () => related("teachingSession"),
      create: async () => {
        db.classes += 1;
        return { id: "s-new" };
      },
    },
    tuitionPackage: { findFirst: async () => related("tuitionPackage") },
    demoRequest: { findFirst: async () => related("demoRequest") },
    tutorProposal: { findFirst: async () => related("tutorProposal") },
    studentProfile: { findUnique: async () => db.profile },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/threads/dual-write", () => ({
  mirrorConversation: vi.fn(),
  mirrorMessage: vi.fn(),
  mirrorStatus: vi.fn(),
  threadsAreAuthoritative: async () => false,
  threadsTableReady: async () => false,
}));
vi.mock("@/lib/threads/reads", () => ({ getThreadForUser: vi.fn(), listThreadsForUser: vi.fn() }));
vi.mock("@/lib/studio/provision", () => ({ ensureStudioRoom: vi.fn() }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn() }));
vi.mock("@/lib/chat/presence", () => ({ markSeen: vi.fn(), presenceOf: vi.fn() }));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/uploads", () => ({ storeUpload: vi.fn() }));

const { getConversationProfile, startClass, startConversationAsTutor } = await import("../service");

const TUTOR = "u-tutor";
const CHILD = { id: "u-child", email: "child@example.com", accountType: "student", deletedAt: null };

beforeEach(() => {
  db.tutors = [{ id: "t-1", userId: TUTOR, deletedAt: null, approved: true }];
  db.users = [{ id: TUTOR, email: "tutor@example.com", accountType: "tutor", deletedAt: null }, CHILD];
  db.blocks = [];
  db.bookings = [];
  db.profile = null;
  db.conversation = null;
  db.upserts = 0;
  db.linked = null;
  db.classes = 0;
});

describe("startConversationAsTutor", () => {
  it("refuses a tutor staff have not approved, and opens nothing", async () => {
    // A fresh self-signup: a tutor account with a draft profile.
    db.tutors = [{ id: "t-1", userId: TUTOR, deletedAt: null, approved: false }];

    const result = await startConversationAsTutor(TUTOR, { email: CHILD.email });

    expect(result).toEqual({ error: "You can start a chat once your tutor profile is approved." });
    expect(db.upserts).toBe(0);
  });

  it("gives one answer for no account, a non-student, the tutor themself and a block", async () => {
    db.users.push({ id: "u-other-tutor", email: "other@example.com", accountType: "tutor", deletedAt: null });

    const answers = [
      await startConversationAsTutor(TUTOR, { email: "nobody@example.com" }),
      await startConversationAsTutor(TUTOR, { email: "other@example.com" }),
      await startConversationAsTutor(TUTOR, { studentId: TUTOR }),
    ];
    // A student with no link to this tutor, then a linked one who blocked them.
    answers.push(await startConversationAsTutor(TUTOR, { email: CHILD.email }));
    db.linked = "tuitionPackage";
    db.blocks = [{ blockerId: CHILD.id, blockedId: TUTOR }];
    answers.push(await startConversationAsTutor(TUTOR, { email: CHILD.email }));

    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toHaveProperty("error");
    expect(db.upserts).toBe(0);
  });

  it("refuses a real student this tutor has never taught, and opens nothing", async () => {
    expect(await startConversationAsTutor(TUTOR, { email: CHILD.email })).toHaveProperty("error");
    expect(await startConversationAsTutor(TUTOR, { studentId: CHILD.id })).toHaveProperty("error");
    expect(db.upserts).toBe(0);
  });

  it.each(["teachingSession", "tuitionPackage", "demoBooking", "demoRequest", "tutorProposal", "conversation"])(
    "opens the chat when the tutor has the student through %s",
    async (model) => {
      db.linked = model;
      expect(await startConversationAsTutor(TUTOR, { studentId: CHILD.id })).toEqual({ conversationId: "c-new" });
    },
  );

  it("still lets an approved tutor add their own student by email", async () => {
    db.linked = "demoBooking";
    expect(await startConversationAsTutor(TUTOR, { email: " Child@Example.com " })).toEqual({ conversationId: "c-new" });
    expect(db.upserts).toBe(1);
  });
});

describe("getConversationProfile, for the tutor", () => {
  const thread = (permanent: boolean) => ({
    id: "c-1",
    studentId: CHILD.id,
    tutorId: TUTOR,
    permanent,
    student: { id: CHILD.id, firstName: "Asha", lastName: "Rao", email: CHILD.email, avatarUrl: null },
    tutor: { id: TUTOR, firstName: "Vikram", lastName: "Mehta", email: "tutor@example.com", avatarUrl: null },
  });

  beforeEach(() => {
    db.profile = {
      phone: "+91 98765 43210",
      parentName: "Meera Rao",
      curriculum: "IB",
      grade: "DP Year 1",
      school: "Pathways World School",
      subjects: ["Physics HL"],
      city: "Gurugram",
      learningModes: ["online"],
      goals: "A 7 in Physics",
    };
  });

  it("holds back the child's phone, school, city and parent until the family books or pays", async () => {
    db.conversation = thread(false);

    const profile = await getConversationProfile(TUTOR, "c-1");

    expect(profile).toMatchObject({ name: "Asha Rao", email: null, phone: null, facts: [], subjects: [], goals: null });
    expect(JSON.stringify(profile)).not.toContain("Meera");
  });

  it("shows them once there is a booking", async () => {
    db.conversation = thread(false);
    db.bookings = [{ id: "b-1", subject: "Physics", scheduledAt: new Date("2026-01-01"), status: "completed", meetLink: null }];

    const profile = await getConversationProfile(TUTOR, "c-1");

    expect(profile?.phone).toBe("+91 98765 43210");
    expect(profile?.facts).toContainEqual({ label: "Parent", value: "Meera Rao" });
    // Even then, the platform is the channel: no address to take it elsewhere.
    expect(profile?.email).toBeNull();
    expect(JSON.stringify(profile)).not.toContain(CHILD.email);
  });
});

describe("startClass", () => {
  // A thread the tutor can reach — a free one, before any booking.
  beforeEach(() => {
    db.conversation = { id: "c-1", studentId: CHILD.id, tutorId: TUTOR, status: "active", permanent: false };
  });

  it("will not put a class on the timetable of a student the tutor does not have", async () => {
    const result = await startClass(TUTOR, "c-1", { subject: "Physics", minutes: 60 });

    expect(result).toHaveProperty("error");
    expect(String((result as { error: string }).error)).toMatch(/once this student has booked you/);
    expect(db.classes).toBe(0);
  });
});

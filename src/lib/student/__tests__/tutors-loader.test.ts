import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `tutors-loader.ts` reads four tables, so Prisma is replaced here and the
 * tests are about the one piece of logic the database cannot answer for: how a
 * chat thread's `Conversation.tutorId` (a `User.id`) becomes a `Tutor` row.
 *
 * That resolution used to run through the directory map, which is capped at
 * `DIRECTORY_CAP` and ordered by rating — so an admin-assigned tutor, who has a
 * thread and a `TuitionPackage` but no `TeachingSession`, fell out of the
 * student's "My tutors" the moment the published roster passed 300 and pushed
 * them past the cap. These tests are what fails if that cap creeps back into
 * the answer.
 */
const db = {
  tutor: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  conversation: { findMany: vi.fn() },
  demoRequest: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { DIRECTORY_CAP, loadStudentTutors } = await import("../tutors-loader");

type Args = Record<string, unknown>;

/**
 * The logins a `findMany` was narrowed to, or null when it was the directory
 * read. `userId: { in: [...] }` is the only thing that tells the two apart, and
 * it is also the thing most of these tests are asserting about.
 */
function keyedIn(args: Args | undefined): string[] | null {
  const where = args?.where as { userId?: { in?: string[] } } | undefined;
  return where?.userId?.in ?? null;
}

const isKeyedRead = (args: Args | undefined) => keyedIn(args) !== null;

/** Every keyed read that happened, so a test can assert there was exactly one. */
const keyedCalls = (): Args[] => db.tutor.findMany.mock.calls.map(([args]) => args as Args).filter(isKeyedRead);

/**
 * A `Tutor` row as the directory query selects it. Bare on purpose: a test adds
 * only the fields it is about, exactly like `tutor-filters.test.ts`.
 */
function directoryRow(overrides: { id: string } & Partial<Args>): Args {
  return {
    slug: overrides.id,
    displayName: overrides.id,
    userId: null,
    avatarUrl: null,
    headline: null,
    hourlyRate: null,
    currency: "INR",
    rating: null,
    reviewCount: 0,
    experienceYears: null,
    verified: true,
    profile: null,
    subjects: [],
    curriculums: [],
    locations: [],
    availability: [],
    ...overrides,
  };
}

/** A `Tutor` row as the keyed read selects it — five columns, nothing else. */
function keyedRow(over: { id: string; userId: string } & Partial<Args>): Args {
  return { slug: over.id, displayName: over.id, avatarUrl: null, ...over };
}

function thread(over: { id: string; tutorId: string } & Partial<Args>): Args {
  return { lastMessageAt: new Date("2026-11-01T10:00:00Z"), messages: [], ...over };
}

function session(over: { tutorId: string; tutor: Args } & Partial<Args>): Args {
  return {
    subject: "Maths AA HL",
    scheduledAt: new Date("2026-10-01T10:00:00Z"),
    status: "completed",
    ...over,
  };
}

/**
 * Wires the four reads. `directory` and `keyed` both come back from
 * `prisma.tutor.findMany`, told apart by the `where` the loader built — which is
 * also how the tests below can count the keyed reads.
 */
function given({
  directory = [] as Args[],
  keyed = [] as Args[],
  sessions = [] as Args[],
  conversations = [] as Args[],
}) {
  db.tutor.findMany.mockImplementation(async (args: Args) => (isKeyedRead(args) ? keyed : directory));
  db.teachingSession.findMany.mockResolvedValue(sessions);
  db.conversation.findMany.mockResolvedValue(conversations);
  db.demoRequest.findMany.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadStudentTutors — resolving a thread's tutor", () => {
  it("keeps an admin-assigned tutor who is outside the capped directory", async () => {
    // The regression. The assignment opened a thread and scheduled nothing, and
    // this tutor is published but ranks below the top 300 by rating, so the
    // directory page never mentions them. Resolving the thread against that
    // page told the student they had no tutors — while an admin was looking at
    // the assignment they had just made.
    given({
      directory: [directoryRow({ id: "somebody-else", userId: "u-else" })],
      keyed: [keyedRow({ id: "t-assigned", userId: "u-assigned", displayName: "Priya", avatarUrl: "/p.jpg" })],
      conversations: [thread({ id: "c1", tutorId: "u-assigned" })],
    });

    const { mine } = await loadStudentTutors("s1");

    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      tutorId: "t-assigned",
      slug: "t-assigned",
      displayName: "Priya",
      photoUrl: "/p.jpg",
      conversationId: "c1",
    });
  });

  it("reports no class rather than a zeroth one for a thread-only tutor", async () => {
    // An assignment is not a lesson. `classesDone` is a count of delivered
    // classes and 0 is the true one here, but `subject`, `nextClassAt` and
    // `lastClassAt` must stay null: the page renders those as "nothing
    // scheduled", and inventing a subject off the package would be the page
    // claiming a timetable that does not exist.
    given({
      keyed: [keyedRow({ id: "t1", userId: "u1" })],
      conversations: [thread({ id: "c1", tutorId: "u1" })],
    });

    expect((await loadStudentTutors("s1")).mine[0]).toMatchObject({
      classesDone: 0,
      subject: null,
      nextClassAt: null,
      lastClassAt: null,
    });
  });

  it("asks for the unresolved logins once, and only those", async () => {
    // The fix must not become a query per thread. One read, keyed on the
    // distinct logins the other two reads could not answer for: the directory
    // tutor and the session tutor are already known and must not be re-read,
    // and two threads naming the same login must not ask twice.
    given({
      directory: [directoryRow({ id: "t-dir", userId: "u-dir" })],
      keyed: [keyedRow({ id: "t-new", userId: "u-new" })],
      sessions: [
        session({ tutorId: "t-sess", tutor: { id: "t-sess", slug: "t-sess", displayName: "S", avatarUrl: null, userId: "u-sess" } }),
      ],
      conversations: [
        thread({ id: "c1", tutorId: "u-dir" }),
        thread({ id: "c2", tutorId: "u-sess" }),
        thread({ id: "c3", tutorId: "u-new" }),
        thread({ id: "c4", tutorId: "u-new" }),
      ],
    });

    await loadStudentTutors("s1");

    expect(keyedCalls()).toHaveLength(1);
    expect(keyedIn(keyedCalls()[0])).toEqual(["u-new"]);
  });

  it("does not read at all when every thread already resolves", async () => {
    // A student whose tutors all teach them is the common case. It should cost
    // the same four queries it always did.
    given({
      directory: [directoryRow({ id: "t1", userId: "u1" })],
      conversations: [thread({ id: "c1", tutorId: "u1" })],
    });

    await loadStudentTutors("s1");

    expect(keyedCalls()).toHaveLength(0);
    expect((await loadStudentTutors("s1")).mine).toHaveLength(1);
  });

  it("still asks only for published tutors", async () => {
    // The old code gated a thread-only tutor on being in the published
    // directory. Uncapping that lookup must not also un-gate it: a tutor who
    // was never approved, or who has been unpublished, is not someone to put in
    // front of a student as theirs. The gate moved into the `where`; it did not
    // disappear.
    given({
      keyed: [],
      conversations: [thread({ id: "c1", tutorId: "u-unpublished" })],
    });

    const { mine } = await loadStudentTutors("s1");

    expect(mine).toEqual([]);
    expect(keyedCalls()[0].where).toMatchObject({ deletedAt: null, status: "active", approved: true });
  });

  it("folds the thread onto a tutor the student already has classes with", async () => {
    // The same tutor must not appear twice because they are reachable two ways.
    // The session row owns the name and the class facts; the thread only adds
    // the conversation and its last line.
    given({
      sessions: [
        session({ tutorId: "t1", tutor: { id: "t1", slug: "priya", displayName: "Priya", avatarUrl: null, userId: "u1" } }),
      ],
      conversations: [
        thread({ id: "c1", tutorId: "u1", messages: [{ body: "See you Tuesday", kind: "text", createdAt: new Date() }] }),
      ],
    });

    const { mine } = await loadStudentTutors("s1");

    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      tutorId: "t1",
      displayName: "Priya",
      classesDone: 1,
      conversationId: "c1",
      lastMessage: "See you Tuesday",
    });
    // Nothing was unresolved, so the keyed read never ran.
    expect(keyedCalls()).toHaveLength(0);
  });

  it("drops the thread-only rows, and nothing else, when `Tutor` is not migrated", async () => {
    // `isMissingSchema` matches by CODE — 42P01 is what the driver raises for a
    // missing relation. The page degrades to "no tutors yet" instead of 500ing,
    // which is this file's existing discipline and has to cover the new read
    // too.
    db.tutor.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "42P01" }));
    db.teachingSession.findMany.mockResolvedValue([]);
    db.conversation.findMany.mockResolvedValue([thread({ id: "c1", tutorId: "u1" })]);
    db.demoRequest.findMany.mockResolvedValue([]);

    const data = await loadStudentTutors("s1");

    expect(data.migrated).toBe(false);
    expect(data.mine).toEqual([]);
  });

  it("lets a real database failure through rather than reporting an empty roster", async () => {
    // The difference between "this feature is not switched on" and "the
    // database is down" is the whole point of matching on the code. A dropped
    // connection rendered as "you have no tutors" is a lie a parent would act
    // on.
    given({
      directory: [directoryRow({ id: "t-dir", userId: "u-dir" })],
      conversations: [thread({ id: "c1", tutorId: "u-nobody" })],
    });
    db.tutor.findMany.mockImplementation(async (args: Args) => {
      if (isKeyedRead(args)) throw new Error("connection terminated");
      return [directoryRow({ id: "t-dir", userId: "u-dir" })];
    });

    await expect(loadStudentTutors("s1")).rejects.toThrow("connection terminated");
  });
});

describe("loadStudentTutors — the cap it still reports", () => {
  it("flags a full directory page, because that count is a floor", async () => {
    // `capped` is the directory's own honesty, and it is unrelated to "My
    // tutors" now. Asserted here so the two cannot be confused again.
    given({ directory: Array.from({ length: DIRECTORY_CAP }, (_, i) => directoryRow({ id: `t${i}` })) });

    const data = await loadStudentTutors("s1");

    expect(data.capped).toBe(true);
    expect(data.directory).toHaveLength(DIRECTORY_CAP);
  });

  it("returns the empty shape without touching the database for a missing student", async () => {
    expect((await loadStudentTutors("")).mine).toEqual([]);
    expect(db.tutor.findMany).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Step 4 of the §5.4 migration: reading from `Thread` returns what reading
 * from `Conversation` returned.
 *
 * The plan's verification for step 4 is "error rate and unread counts
 * unchanged for 7 days". That is a production observation, and by the time it
 * fails the old path has been off for a week. This is the local form of the
 * same claim, and it is stronger: for the same data, the two paths return the
 * *same rows*, field by field.
 *
 * ## Why a shared fixture and not two hand-written expectations
 *
 * Because a mock tuned per path proves nothing. If I write what
 * `conversation.findMany` returns and separately write what
 * `thread.findMany` returns, I will write them to agree, and the test will
 * pass whatever the code does.
 *
 * So there is exactly one fixture — `WORLD` — describing people, threads and
 * messages once. The fake database *derives* both shapes from it: the
 * `Conversation` shape for the old path and the `Thread` shape for the new
 * one. Neither derivation knows what the functions under test expect. A real
 * difference in how the two paths read that data shows up as a diff.
 *
 * This is the same reasoning the backfill verifier uses — compare two
 * representations of one truth, never two hand-written lists.
 */

type Person = { id: string; firstName: string | null; lastName: string | null; email: string; avatarUrl: string | null };

type Msg = {
  id: string;
  senderId: string;
  body: string;
  kind: string;
  createdAt: Date;
  readAt: Date | null;
  deletedAt: Date | null;
};

type World = {
  people: Person[];
  /** Tutor profile rows, which carry the photo the chat must prefer. */
  tutorProfiles: Array<{ userId: string; avatarUrl: string | null; deletedAt: Date | null }>;
  threads: Array<{
    id: string;
    kind: "tutoring" | "support";
    subject: string | null;
    status: "active" | "closed";
    permanent: boolean;
    lastMessageAt: Date | null;
    createdAt: Date;
    /** For tutoring threads: who is the student and who is the tutor. */
    participants: Array<{ userId: string; role: string; invisible: boolean; leftAt: Date | null }>;
    messages: Msg[];
  }>;
};

const STUDENT: Person = {
  id: "u-student",
  firstName: "Aisha",
  lastName: "Rahman",
  email: "aisha@example.com",
  avatarUrl: "https://cdn.example.com/user-aisha.png",
};
const TUTOR: Person = {
  id: "u-tutor",
  firstName: "Vikram",
  lastName: null,
  email: "vikram@example.com",
  avatarUrl: "https://cdn.example.com/user-vikram.png",
};
/** Operations, sitting invisibly in the tutoring thread. */
const OBSERVER: Person = {
  id: "u-ops",
  firstName: "Ops",
  lastName: "Desk",
  email: "ops@ibgram.com",
  avatarUrl: null,
};

const WORLD: World = {
  people: [STUDENT, TUTOR, OBSERVER],
  tutorProfiles: [
    // The profile photo, which must win over `User.avatarUrl` for a student
    // looking at their tutor.
    { userId: TUTOR.id, avatarUrl: "https://cdn.example.com/profile-vikram.jpg", deletedAt: null },
  ],
  threads: [
    {
      id: "t-tutoring",
      kind: "tutoring",
      subject: null,
      status: "active",
      permanent: true,
      lastMessageAt: new Date("2026-03-02T10:00:00Z"),
      createdAt: new Date("2026-01-01T00:00:00Z"),
      participants: [
        { userId: STUDENT.id, role: "student", invisible: false, leftAt: null },
        { userId: TUTOR.id, role: "tutor", invisible: false, leftAt: null },
        // An invisible observer must not become "the other party".
        { userId: OBSERVER.id, role: "observer", invisible: true, leftAt: null },
      ],
      messages: [
        {
          id: "m-1",
          senderId: TUTOR.id,
          body: "Shall we move Thursday to 5pm?",
          kind: "text",
          createdAt: new Date("2026-03-01T09:00:00Z"),
          readAt: new Date("2026-03-01T09:30:00Z"),
          deletedAt: null,
        },
        {
          id: "m-2",
          senderId: TUTOR.id,
          body: "",
          kind: "image",
          createdAt: new Date("2026-03-02T10:00:00Z"),
          // Unread by the student: this is the count parity turns on.
          readAt: null,
          deletedAt: null,
        },
      ],
    },
  ],
};

const state = vi.hoisted(() => ({
  world: null as unknown,
  viewer: "u-student",
  tableExists: true,
  /** What each list query asked for, to hold the list to a bounded read. */
  listArgs: [] as unknown[],
  /** Every UPDATE of a message, to hold the thread GET to reading only. */
  messageUpdates: [] as unknown[],
}));

/**
 * Who is reading. A variable, not a constant: the closed-thread rule is
 * asymmetric — the tutor keeps the thread, the student loses it — so a fake
 * that hardcodes one viewer cannot express the half of the rule that matters.
 * The first version did hardcode it, and the resulting test asserted the
 * tutor saw nothing, which is the opposite of the rule.
 */
const VIEWER = STUDENT.id;

/**
 * A fake database that answers from `WORLD` in whichever shape it is asked for.
 *
 * It implements only the queries these two read paths make, and it implements
 * them from the fixture rather than from a canned response — so it cannot
 * flatter either path.
 */
const db = vi.hoisted(() => {
  const world = () => state.world as World;
  const viewer = () => state.viewer;

  const personOf = (id: string) => world().people.find((p) => p.id === id)!;

  const pick = (p: Person) => ({
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    email: p.email,
    avatarUrl: p.avatarUrl,
  });

  const unreadFor = (messages: Msg[], userId: string) =>
    messages.filter((m) => m.readAt === null && m.senderId !== userId).length;

  const newestFirst = (messages: Msg[]) =>
    [...messages].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const byActivity = <T extends { lastMessageAt: Date | null; createdAt: Date }>(rows: T[]) =>
    [...rows].sort(
      (a, b) =>
        (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0) ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );

  return {
    prisma: {
      /**
       * Two raw queries reach here.
       *
       * The existence probe `threadsAreAuthoritative` makes before honouring
       * the read flag. `state.tableExists` lets a test express the
       * flag-set-but-unmigrated environment, which is the combination that
       * loses messages in front of the user.
       *
       * And `threadTails`, the list's newest message and unread count per
       * thread, answered from the fixture for whichever ids it is handed. A
       * conversation and its thread share an id here, so both paths ask the
       * same question and the fixture alone decides the answer.
       */
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (!strings.join("?").includes("LATERAL")) return [{ ok: state.tableExists }];
        const ids = values.find(Array.isArray) as string[];
        const reader = values.find((value) => typeof value === "string") as string;
        return ids.flatMap((id) => {
          const t = world().threads.find((x) => x.id === id);
          if (!t) return [];
          const last = newestFirst(t.messages)[0];
          return [
            {
              id,
              body: last?.body ?? null,
              kind: last?.kind ?? null,
              createdAt: last?.createdAt ?? null,
              senderId: last?.senderId ?? null,
              deletedAt: last?.deletedAt ?? null,
              unread: unreadFor(newestFirst(t.messages).slice(0, 100), reader),
            },
          ];
        });
      },

      /** The OLD path's source. Derived from the same fixture. */
      conversation: {
        findMany: async (args: { where: unknown }) => {
          state.listArgs.push(args);
          const rows = world()
            .threads.filter((t) => t.kind === "tutoring")
            .filter((t) => t.participants.some((p) => p.userId === viewer() && !p.leftAt))
            .map((t) => {
              const studentId = t.participants.find((p) => p.role === "student")!.userId;
              const tutorId = t.participants.find((p) => p.role === "tutor")!.userId;
              return {
                // A conversation and its mirrored thread share an id in this
                // fixture, because the parity claim is about content and a
                // differing id would make every comparison fail for a reason
                // that is not the one under test.
                id: t.id,
                studentId,
                tutorId,
                status: t.status,
                permanent: t.permanent,
                lastMessageAt: t.lastMessageAt,
                createdAt: t.createdAt,
                student: pick(personOf(studentId)),
                tutor: pick(personOf(tutorId)),
                messages: newestFirst(t.messages)
                  .slice(0, 1)
                  .map((m) => ({
                    body: m.body,
                    kind: m.kind,
                    createdAt: m.createdAt,
                    senderId: m.senderId,
                    deletedAt: m.deletedAt,
                  })),
                _count: { messages: unreadFor(t.messages, viewer()) },
              };
            });
          return byActivity(rows);
        },
        findUnique: async ({ where }: { where: { id: string } }) => {
          const t = world().threads.find((x) => x.id === where.id && x.kind === "tutoring");
          if (!t) return null;
          const studentId = t.participants.find((p) => p.role === "student")!.userId;
          const tutorId = t.participants.find((p) => p.role === "tutor")!.userId;
          return {
            id: t.id,
            studentId,
            tutorId,
            status: t.status,
            permanent: t.permanent,
            student: pick(personOf(studentId)),
            tutor: pick(personOf(tutorId)),
          };
        },
      },

      /** The NEW path's source. Same fixture, thread shape. */
      thread: {
        findMany: async (args: { where: { kind?: string | { in?: string[] } } }) => {
          /**
           * The `kind` filter is applied, not ignored.
           *
           * Both read paths query this table: the new one for `{ in: ["tutoring",
           * "support"] }`, the old one for `"support"` alone. A fake that drops
           * the filter hands the old path a tutoring thread, which
           * `supportThreadsFor` dutifully re-shapes as a support row — so the
           * old path reports two threads where the fixture has one, and the
           * parity assertion fails for a reason that exists only in the test.
           */
          state.listArgs.push(args);
          const want = args.where.kind;
          const kinds =
            typeof want === "string" ? [want] : Array.isArray(want?.in) ? want.in : ["tutoring", "support"];

          const rows = world()
            .threads.filter((t) => kinds.includes(t.kind))
            .filter((t) => t.participants.some((p) => p.userId === viewer() && !p.leftAt))
            .map((t) => ({
              id: t.id,
              kind: t.kind,
              subject: t.subject,
              status: t.status,
              permanent: t.permanent,
              lastMessageAt: t.lastMessageAt,
              createdAt: t.createdAt,
              participants: t.participants.map((p) => ({
                userId: p.userId,
                role: p.role,
                invisible: p.invisible,
                leftAt: p.leftAt,
                user: pick(personOf(p.userId)),
              })),
              messages: newestFirst(t.messages)
                .slice(0, 1)
                .map((m) => ({
                  body: m.body,
                  kind: m.kind,
                  createdAt: m.createdAt,
                  senderId: m.senderId,
                  deletedAt: m.deletedAt,
                })),
              _count: { messages: unreadFor(t.messages, viewer()) },
            }));
          return byActivity(rows);
        },
        findFirst: async ({ where }: { where: { id?: string; OR?: Array<{ id?: string; conversationId?: string }> } }) => {
          // The new path asks for the thread by its own id OR its conversation's;
          // they are one id in this fixture.
          const wanted = where.OR ? where.OR.map((match) => match.id ?? match.conversationId) : [where.id];
          const t = world().threads.find(
            (x) => wanted.includes(x.id) && x.participants.some((p) => p.userId === viewer() && !p.leftAt),
          );
          if (!t) return null;
          return {
            id: t.id,
            kind: t.kind,
            subject: t.subject,
            status: t.status,
            permanent: t.permanent,
            participants: t.participants.map((p) => ({
              userId: p.userId,
              role: p.role,
              invisible: p.invisible,
              leftAt: p.leftAt,
              user: pick(personOf(p.userId)),
            })),
          };
        },
      },

      message: {
        findFirst: async () => {
          const t = world().threads[0]!;
          const unread = [...t.messages]
            .filter((m) => m.readAt === null && m.senderId !== viewer())
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
          return unread ? { id: unread.id } : null;
        },
        updateMany: async (args: unknown) => {
          state.messageUpdates.push(args);
          return { count: 0 };
        },
        // Honours the order and the limit it is asked for: the page is the
        // newest N, read newest-first and then put back in thread order.
        findMany: async (args: { orderBy?: Array<{ createdAt?: "asc" | "desc" }>; take?: number }) => {
          const t = world().threads[0]!;
          const direction = args.orderBy?.[0]?.createdAt === "desc" ? -1 : 1;
          return [...t.messages]
            .sort((a, b) => direction * (a.createdAt.getTime() - b.createdAt.getTime()))
            .slice(0, args.take ?? t.messages.length)
            .map((m) => ({
              id: m.id,
              senderId: m.senderId,
              body: m.body,
              kind: m.kind,
              attachmentUrl: null,
              attachmentName: null,
              attachmentMime: null,
              attachmentSize: null,
              meta: null,
              createdAt: m.createdAt,
              readAt: m.readAt,
              deletedAt: m.deletedAt,
              replyToId: null,
              replyTo: null,
            }));
        },
      },

      tutor: {
        findMany: async ({ where }: { where: { userId: { in: string[] } } }) => {
          const ids = new Set(where.userId.in);
          return world()
            .tutorProfiles.filter((t) => ids.has(t.userId) && t.deletedAt === null && t.avatarUrl)
            .map((t) => ({ userId: t.userId, avatarUrl: t.avatarUrl }));
        },
      },
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
// Presence is an in-memory map keyed by time; pinned so a parity diff is never
// a clock difference.
vi.mock("@/lib/chat/presence", () => ({
  markSeen: () => {},
  presenceOf: () => ({ online: false, typing: false }),
}));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));

async function readBothWays(id?: string) {
  const who = state.viewer;
  vi.resetModules();

  delete process.env.THREADS_READ_SOURCE;
  const oldPath = await import("@/lib/chat/service");
  const fromConversation = id ? await oldPath.getConversation(who, id) : await oldPath.listConversations(who);

  vi.resetModules();
  process.env.THREADS_READ_SOURCE = "thread";
  const newPath = await import("@/lib/chat/service");
  const fromThread = id ? await newPath.getConversation(who, id) : await newPath.listConversations(who);

  delete process.env.THREADS_READ_SOURCE;
  return { fromConversation, fromThread };
}

beforeEach(() => {
  state.world = structuredClone(WORLD);
  state.viewer = STUDENT.id;
  state.tableExists = true;
  state.listArgs = [];
  state.messageUpdates = [];
  delete process.env.THREADS_READ_SOURCE;
});

describe("the read flip changes the source, not the answer", () => {
  it("returns an identical thread list from either model", async () => {
    const { fromConversation, fromThread } = await readBothWays();

    expect(fromThread).toEqual(fromConversation);
  });

  it("returns an identical unread count", async () => {
    /**
     * Called out separately because it is the number the plan's step-4
     * verification watches, and the one nobody notices going wrong. A badge
     * that reads 0 when two messages are waiting looks like a quiet product,
     * not like a broken migration.
     */
    const { fromConversation, fromThread } = await readBothWays();

    expect((fromThread as Array<{ unread: number }>)[0]!.unread).toBe(1);
    expect((fromThread as Array<{ unread: number }>)[0]!.unread).toBe(
      (fromConversation as Array<{ unread: number }>)[0]!.unread,
    );
  });

  it("returns an identical thread detail from either model", async () => {
    const { fromConversation, fromThread } = await readBothWays("t-tutoring");

    expect(fromThread).toEqual(fromConversation);
  });

  it("prefers the tutor's profile photo on both paths", async () => {
    // `User.avatarUrl` and `Tutor.avatarUrl` differ in the fixture on purpose:
    // a path that forgot the profile lookup would return the account picture
    // and still look plausible.
    const { fromConversation, fromThread } = await readBothWays();

    const url = (rows: unknown) => (rows as Array<{ other: { avatarUrl: string | null } }>)[0]!.other.avatarUrl;
    expect(url(fromThread)).toBe("https://cdn.example.com/profile-vikram.jpg");
    expect(url(fromThread)).toBe(url(fromConversation));
  });

  it("never names an invisible observer as the other party", async () => {
    /**
     * The `Conversation` path cannot get this wrong — it reads `tutorId` from a
     * column. The `Thread` path picks a participant out of a list, so it can,
     * and the failure is that a student being observed sees their conversation
     * retitled to a staff member's name. That is a privacy breach dressed as a
     * UI glitch.
     */
    const { fromThread } = await readBothWays();
    const rows = fromThread as Array<{ other: { id: string; email: string } }>;

    expect(rows[0]!.other.id).toBe(TUTOR.id);
    expect(JSON.stringify(rows)).not.toContain("ops@ibgram.com");
  });
});

describe("rules that must survive the flip", () => {
  it("does not fall back to an invisible observer when the tutor's row is gone", async () => {
    /**
     * The case the earlier versions of this test missed — twice — and each
     * time it took deliberately deleting the guard to find out.
     *
     * The line that picks the other party searches by ROLE first, so
     * `role === "tutor"` finds the tutor whether or not the privacy filter
     * ran. Attempt one filtered nothing and still passed. Attempt two marked
     * the tutor as having left, and still passed: a departed tutor is found by
     * that same role search, so the `?? others[0]` fallback never fired.
     *
     * The fallback fires only when NO participant matches the expected role,
     * and the way that happens in production is an account deletion:
     * `ThreadParticipant` cascades on `User`, so deleting a tutor removes
     * their row and leaves the thread holding a student and an invisible
     * operations observer. Then `others[0]` is the observer.
     *
     * Without the filter that is a privacy breach dressed as a UI glitch —
     * the student's thread is retitled to a staff member's name, with their
     * address in the payload. With it there is no other party, which is the
     * truth about a thread whose tutor no longer exists.
     */
    (state.world as World).threads[0]!.participants = (state.world as World).threads[0]!.participants.filter(
      (p) => p.role !== "tutor",
    );

    vi.resetModules();
    process.env.THREADS_READ_SOURCE = "thread";
    const newPath = await import("@/lib/chat/service");
    const rows = (await newPath.listConversations(VIEWER)) as Array<{ other: { id: string; name: string } }>;
    const detail = (await newPath.getConversation(VIEWER, "t-tutoring")) as { other: { id: string } } | null;
    delete process.env.THREADS_READ_SOURCE;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.other.id, "an invisible observer was named as the other party").not.toBe(OBSERVER.id);
    expect(JSON.stringify(rows)).not.toContain("ops@ibgram.com");
    expect(JSON.stringify(rows)).not.toContain("Ops Desk");

    // The detail view reaches the same line by the same route.
    expect(detail?.other.id).not.toBe(OBSERVER.id);
    expect(JSON.stringify(detail)).not.toContain("ops@ibgram.com");
  });

  it("hides a closed thread from the student on both paths", async () => {
    (state.world as World).threads[0]!.status = "closed";

    const { fromConversation, fromThread } = await readBothWays();

    expect(fromConversation).toEqual([]);
    expect(fromThread).toEqual([]);
  });

  it("keeps a closed thread visible to the tutor on both paths", async () => {
    /**
     * The other half of the rule, and the half a thread-path implementation is
     * likely to drop: `status === "active"` alone is a filter that reads
     * correctly and deletes the tutor's own history from their own list.
     */
    (state.world as World).threads[0]!.status = "closed";
    state.viewer = TUTOR.id;

    const { fromConversation, fromThread } = await readBothWays();

    expect(fromConversation).toHaveLength(1);
    expect(fromThread).toEqual(fromConversation);
    expect((fromThread as Array<{ viewerRole: string }>)[0]!.viewerRole).toBe("tutor");
  });

  it("drops a thread the viewer has left, on the thread path", async () => {
    (state.world as World).threads[0]!.participants = (state.world as World).threads[0]!.participants.map((p) =>
      p.userId === VIEWER ? { ...p, leftAt: new Date("2026-02-01T00:00:00Z") } : p,
    );

    vi.resetModules();
    process.env.THREADS_READ_SOURCE = "thread";
    const newPath = await import("@/lib/chat/service");
    expect(await newPath.listConversations(VIEWER)).toEqual([]);

    // And the detail view must refuse too — otherwise the URL still works
    // after someone is removed from a thread.
    expect(await newPath.getConversation(VIEWER, "t-tutoring")).toBeNull();
    delete process.env.THREADS_READ_SOURCE;
  });
});

describe("reads that stay cheap as threads grow", () => {
  it("lists threads with a limit, and reads no messages through the relation", async () => {
    /**
     * Without Prisma's relationJoins preview a nested `messages: { take: 1 }`
     * is one query with no LIMIT, cut down in memory: every list call read
     * every message of every thread the viewer is in. A relation `_count` with
     * a filter aggregates the whole Message table. Both paths, both kinds.
     */
    await readBothWays();

    expect(state.listArgs.length).toBeGreaterThanOrEqual(3);
    for (const args of state.listArgs as Array<{ take?: number; include?: object; select?: object }>) {
      expect(args.take, "a thread list with no limit").toBeGreaterThan(0);
      for (const shape of [args.include, args.select]) {
        expect(shape ?? {}).not.toHaveProperty("messages");
        expect(shape ?? {}).not.toHaveProperty("_count");
      }
    }
  });

  it("writes nothing when a thread is opened, on either path", async () => {
    // Reading is a POST of its own now; the GET ran an UPDATE on every poll.
    await readBothWays("t-tutoring");

    expect(state.messageUpdates).toEqual([]);
  });

  it("opens on the newest page, in thread order, and says there is more", async () => {
    // It was the OLDEST 500, so past 500 messages the new ones never showed.
    const thread = (state.world as World).threads[0]!;
    thread.messages = Array.from({ length: 150 }, (_, i) => ({
      id: `m-${String(i).padStart(3, "0")}`,
      senderId: TUTOR.id,
      body: `line ${i}`,
      kind: "text",
      createdAt: new Date(Date.UTC(2026, 2, 1, 0, i)),
      readAt: new Date(Date.UTC(2026, 2, 2)),
      deletedAt: null,
    }));

    const { fromConversation, fromThread } = await readBothWays("t-tutoring");

    for (const detail of [fromConversation, fromThread] as Array<{ messages: Array<{ id: string }>; hasOlder: boolean }>) {
      expect(detail.messages).toHaveLength(100);
      expect(detail.messages[0]!.id).toBe("m-050");
      expect(detail.messages[99]!.id).toBe("m-149");
      expect(detail.hasOlder).toBe(true);
    }
  });
});

describe("the flag itself", () => {
  it("defaults to the old model when unset", async () => {
    vi.resetModules();
    delete process.env.THREADS_READ_SOURCE;
    const { threadsAreAuthoritative } = await import("@/lib/threads/dual-write");
    expect(await threadsAreAuthoritative()).toBe(false);
  });

  it("defaults to the old model for a misspelled value", async () => {
    // The safe direction. The old model is the one with every historical
    // message in it, so anything but an exact match must read from it.
    for (const value of ["threads", "Thread ", "true", "1", "", "  "]) {
      vi.resetModules();
      process.env.THREADS_READ_SOURCE = value;
      const { threadsAreAuthoritative } = await import("@/lib/threads/dual-write");
      expect(await threadsAreAuthoritative(), `"${value}" was treated as the flip`).toBe(
        value.trim().toLowerCase() === "thread",
      );
    }
    delete process.env.THREADS_READ_SOURCE;
  });

  it("ignores the flag on an environment where the migration is not applied", async () => {
    /**
     * The state that loses messages silently.
     *
     * Mirroring is skipped when `Thread` is absent — that is what keeps
     * messaging up before the migration. So the flag and the table are
     * independent facts, and setting the flag without the table gives: write
     * to `Conversation` succeeds, mirror skipped by design, read from `Thread`
     * finds nothing. Every message sends and then vanishes, with a healthy
     * log on every side.
     *
     * `.env` files travel between environments, so a flag set during a staging
     * rehearsal is one copy away from doing this in production.
     */
    state.tableExists = false;

    vi.resetModules();
    process.env.THREADS_READ_SOURCE = "thread";
    const { threadsAreAuthoritative } = await import("@/lib/threads/dual-write");
    expect(await threadsAreAuthoritative()).toBe(false);

    // And the reads really do fall back, rather than merely reporting false.
    const service = await import("@/lib/chat/service");
    const rows = (await service.listConversations(VIEWER)) as unknown[];
    delete process.env.THREADS_READ_SOURCE;

    expect(rows, "the flag was honoured without the table and the list came back empty").toHaveLength(1);
  });

  it("honours the flag once the table is there", async () => {
    state.tableExists = true;

    vi.resetModules();
    process.env.THREADS_READ_SOURCE = "thread";
    const { threadsAreAuthoritative } = await import("@/lib/threads/dual-write");
    expect(await threadsAreAuthoritative()).toBe(true);
    delete process.env.THREADS_READ_SOURCE;
  });
});

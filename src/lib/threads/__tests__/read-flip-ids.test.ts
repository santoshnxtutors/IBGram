// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The step-4 read flip must not rename a thread.
 *
 * A mirrored tutoring thread has its own `Thread.id`, different from its
 * conversation's. Dual-write continues through step 4, so every write still
 * addresses it by the conversation id: a message, an attachment, a class card,
 * close and reopen, the stream, every `?c=` email link. The read path listed
 * `Thread.id`, so the first send after the flag was set was a 404. The parity
 * test cannot see this — its fixture gives a conversation and its thread one
 * id — so this one gives them two. The database is a fake: .env points at
 * production.
 */

const h = vi.hoisted(() => ({
  findFirstWhere: [] as unknown[],
  messageWhere: [] as unknown[],
  seen: [] as string[],
  presenceAsked: [] as string[],
}));

const AT = new Date("2026-12-01T09:00:00Z");
const party = (id: string, firstName: string) => ({ id, firstName, lastName: null, email: `${id}@example.com`, avatarUrl: null });
const seat = (userId: string, role: string, firstName: string) => ({
  userId,
  role,
  invisible: false,
  leftAt: null,
  user: party(userId, firstName),
});

const TUTORING = {
  id: "thr_tutoring",
  conversationId: "conv_1",
  kind: "tutoring",
  subject: null,
  status: "active",
  permanent: true,
  lastMessageAt: AT,
  createdAt: AT,
  participants: [seat("u-student", "student", "Aisha"), seat("u-tutor", "tutor", "Vikram")],
};
const SUPPORT = {
  ...TUTORING,
  id: "thr_support",
  conversationId: null,
  kind: "support",
  subject: "Billing question",
  permanent: false,
  lastMessageAt: new Date("2026-11-30T09:00:00Z"),
  participants: [seat("u-student", "student", "Aisha")],
};

type Where = { kind?: string | { in?: string[] }; OR?: Array<{ id?: string; conversationId?: string }>; id?: string };
const kindMatches = (row: { kind: string }, kind: Where["kind"]) =>
  typeof kind === "string" ? row.kind === kind : !kind?.in || kind.in.includes(row.kind);

vi.mock("@/lib/db", () => ({
  prisma: {
    // `threadTails`: no messages in these threads.
    $queryRaw: async () => [],
    thread: {
      findMany: async ({ where }: { where: Where }) => [TUTORING, SUPPORT].filter((row) => kindMatches(row, where.kind)),
      findFirst: async ({ where }: { where: Where }) => {
        h.findFirstWhere.push(where);
        const named = (row: { id: string; conversationId: string | null }) =>
          where.OR
            ? where.OR.some((match) => match.id === row.id || (match.conversationId !== undefined && match.conversationId === row.conversationId))
            : where.id === row.id;
        return [TUTORING, SUPPORT].find((row) => kindMatches(row, where.kind) && named(row)) ?? null;
      },
    },
    message: {
      findMany: async ({ where }: { where: unknown }) => {
        h.messageWhere.push(where);
        return [];
      },
    },
    tutor: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/chat/presence", () => ({
  markSeen: (_userId: string, key: string) => h.seen.push(key),
  presenceOf: (_userId: string, key: string) => {
    h.presenceAsked.push(key);
    return { online: false, typing: false };
  },
}));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (url: string | null) => url }));

const { getThreadForUser, listThreadsForUser } = await import("../reads");

beforeEach(() => {
  h.findFirstWhere = [];
  h.messageWhere = [];
  h.seen = [];
  h.presenceAsked = [];
});

describe("reads from Thread keep the ids the dashboards write with", () => {
  it("lists a mirrored thread under its conversation's id, and a support thread under its own", async () => {
    const rows = await listThreadsForUser("u-student");

    expect(rows.map((row) => row.id)).toEqual(["conv_1", "thr_support"]);
  });

  it("opens a mirrored thread by its conversation's id, reading the thread's own messages", async () => {
    const detail = await getThreadForUser("u-student", "conv_1");

    expect(detail?.id).toBe("conv_1");
    expect(h.findFirstWhere[0]).toMatchObject({ OR: [{ id: "conv_1" }, { conversationId: "conv_1" }] });
    expect(h.messageWhere[0]).toEqual({ threadId: "thr_tutoring" });
    // Presence under the id the stream and the other side hold.
    expect(h.seen).toEqual(["conv_1"]);
    expect(h.presenceAsked).toEqual(["conv_1"]);
  });

  it("still opens it by the thread's own id, and answers with the conversation's", async () => {
    const detail = await getThreadForUser("u-student", "thr_tutoring");

    expect(detail?.id).toBe("conv_1");
    expect(h.messageWhere[0]).toEqual({ threadId: "thr_tutoring" });
  });

  it("opens a support thread, which has no conversation, by its own id", async () => {
    const detail = await getThreadForUser("u-student", "thr_support");

    expect(detail?.id).toBe("thr_support");
    expect(h.messageWhere[0]).toEqual({ threadId: "thr_support" });
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A broadcast reaches its recipients' dashboards, read-only, with per-person
 * read state.
 *
 * Recipients could not open one: the dashboards listed tutoring and support
 * only, so a broadcast was a thread seat nobody could see, and its "Read"
 * column said "Not opened" for ever because nothing outside the staff
 * acknowledgement wrote `lastReadAt`. Both read paths are held to it, since the
 * §5.4 read flip must not change what a family sees. The database is a fake:
 * .env points at production.
 */

const SENT = new Date("2026-12-01T09:00:00Z");

const h = vi.hoisted(() => ({
  lastReadAt: null as Date | null,
  seatUpdates: [] as unknown[],
  messageUpdates: [] as unknown[],
}));

const BROADCAST = {
  id: "b-1",
  subject: "Exam timetable",
  status: "active",
  lastMessageAt: SENT,
  createdAt: SENT,
  recipients: ["u-student"],
  message: {
    id: "m-b1",
    senderId: "u-ops",
    body: "Mock exams move to the week of 12 January.",
    kind: "text",
    createdAt: SENT,
    readAt: null,
    deletedAt: null,
  },
};

vi.mock("@/lib/db", () => {
  const holds = (userId: string) => BROADCAST.recipients.includes(userId);
  const kindOf = (where: { kind?: unknown }) => where.kind;
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // The `Thread` existence probe.
      if (!strings.join("?").includes("LATERAL")) return [{ ok: true }];
      // `threadTails`: the newest message per thread id it is handed.
      const ids = values.find(Array.isArray) as string[];
      return ids
        .filter((id) => id === BROADCAST.id)
        .map((id) => ({ ...BROADCAST.message, id, unread: 1 }));
    },
    conversation: {
      findMany: async () => [],
      findUnique: async () => null,
      findFirst: async () => null,
    },
    thread: {
      findMany: async ({ where }: { where: { kind?: unknown; participants: { some: { userId: string } } } }) => {
        if (kindOf(where) !== "broadcast" || !holds(where.participants.some.userId)) return [];
        return [
          {
            id: BROADCAST.id,
            subject: BROADCAST.subject,
            status: BROADCAST.status,
            lastMessageAt: BROADCAST.lastMessageAt,
            createdAt: BROADCAST.createdAt,
            participants: [{ lastReadAt: h.lastReadAt }],
          },
        ];
      },
      findFirst: async ({ where }: { where: { id: string; kind?: unknown; participants: { some: { userId: string } } } }) => {
        if (kindOf(where) !== "broadcast" || where.id !== BROADCAST.id) return null;
        if (!holds(where.participants.some.userId)) return null;
        return {
          id: BROADCAST.id,
          subject: BROADCAST.subject,
          status: BROADCAST.status,
          participants: [{ lastReadAt: h.lastReadAt }],
        };
      },
    },
    threadParticipant: {
      findFirst: async ({ where }: { where: { threadId: string; userId: string; thread: { kind: { in: string[] } } } }) =>
        where.threadId === BROADCAST.id && holds(where.userId) && where.thread.kind.in.includes("broadcast")
          ? { id: "seat-1", thread: { kind: "broadcast" } }
          : null,
      update: async (args: { where: { id: string }; data: { lastReadAt: Date } }) => {
        h.seatUpdates.push(args);
        h.lastReadAt = args.data.lastReadAt;
        return {};
      },
    },
    message: {
      findFirst: async () => null,
      findMany: async () => [{ ...BROADCAST.message, attachmentUrl: null, attachmentName: null, attachmentMime: null, attachmentSize: null, meta: null, replyToId: null, replyTo: null }],
      updateMany: async (args: unknown) => {
        h.messageUpdates.push(args);
        return { count: 0 };
      },
    },
    tutor: { findMany: async () => [] },
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/chat/presence", () => ({ markSeen: () => {}, presenceOf: () => ({ online: false, typing: false }) }));
vi.mock("@/lib/threads/hub", () => ({ nudge: vi.fn() }));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn() }));

type Row = { id: string; kind?: string; unread: number; other: { name: string }; preview: string | null };

/** Both read paths, the old one first, with fresh module state each. */
async function service(path: "conversation" | "thread") {
  vi.resetModules();
  if (path === "thread") process.env.THREADS_READ_SOURCE = "thread";
  else delete process.env.THREADS_READ_SOURCE;
  return import("@/lib/chat/service");
}

beforeEach(() => {
  h.lastReadAt = null;
  h.seatUpdates = [];
  h.messageUpdates = [];
  delete process.env.THREADS_READ_SOURCE;
});

describe.each(["conversation", "thread"] as const)("on the %s read path", (path) => {
  it("lists the broadcast for its recipient, as an unread announcement", async () => {
    const { listConversations } = await service(path);

    const rows = (await listConversations("u-student")) as Row[];

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "b-1",
      kind: "broadcast",
      unread: 1,
      other: { name: "Exam timetable" },
      preview: "Mock exams move to the week of 12 January.",
    });
  });

  it("counts it read once the recipient's own seat says so", async () => {
    h.lastReadAt = new Date("2026-12-01T10:00:00Z");
    const { listConversations } = await service(path);

    const rows = (await listConversations("u-student")) as Row[];

    expect(rows[0]!.unread).toBe(0);
  });

  it("opens it for a recipient and nobody else", async () => {
    const { getConversation } = await service(path);

    const detail = (await getConversation("u-student", "b-1")) as {
      firstUnreadId: string | null;
      messages: Array<{ id: string; readAt: Date | null; mine: boolean }>;
    } | null;

    expect(detail?.messages.map((m) => m.id)).toEqual(["m-b1"]);
    expect(detail?.firstUnreadId).toBe("m-b1");
    expect(await getConversation("u-stranger", "b-1")).toBeNull();
  });
});

describe("marking a broadcast read", () => {
  it("writes the recipient's own seat, never the shared message", async () => {
    const { markRead, getConversation } = await service("conversation");

    expect(await markRead("u-student", "b-1")).toBe(true);

    expect(h.seatUpdates).toEqual([{ where: { id: "seat-1" }, data: { lastReadAt: expect.any(Date) } }]);
    // `Message.readAt` is one column for every recipient.
    expect(h.messageUpdates).toEqual([]);

    // And the thread now reads as read for this person.
    const detail = (await getConversation("u-student", "b-1")) as { firstUnreadId: string | null } | null;
    expect(detail?.firstUnreadId).toBeNull();
  });

  it("refuses somebody who holds no seat", async () => {
    const { markRead } = await service("conversation");

    expect(await markRead("u-stranger", "b-1")).toBe(false);
    expect(h.seatUpdates).toEqual([]);
  });
});

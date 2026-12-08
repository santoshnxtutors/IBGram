import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The badge's count: the same threads the list counts, summed on the server,
 * from id-only queries.
 */

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  user: { id: "u-1" } as { id: string } | null,
  conversations: vi.fn(),
  threads: vi.fn(),
  tails: vi.fn(),
  authoritative: vi.fn(),
  tableReady: vi.fn(),
  broadcasts: vi.fn(),
  listThreads: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.user }));
vi.mock("@/lib/db", () => {
  const prisma = { conversation: { findMany: h.conversations }, thread: { findMany: h.threads } };
  return { prisma, default: prisma };
});
vi.mock("@/lib/chat/shape", () => ({ LIST_MAX: 50, threadTails: h.tails }));
vi.mock("@/lib/threads/dual-write", () => ({
  threadsAreAuthoritative: h.authoritative,
  threadsTableReady: h.tableReady,
}));
vi.mock("@/lib/threads/reads", () => ({ broadcastsFor: h.broadcasts, listThreadsForUser: h.listThreads }));

const { GET } = await import("../route");

const tails = (counts: Record<string, number>) =>
  new Map(Object.entries(counts).map(([id, unread]) => [id, { last: undefined, unread }]));

beforeEach(() => {
  vi.clearAllMocks();
  h.user = { id: "u-1" };
  h.authoritative.mockResolvedValue(false);
  h.tableReady.mockResolvedValue(true);
  h.conversations.mockResolvedValue([
    { id: "c-open", status: "active", tutorId: "u-2" },
    // Closed by the tutor: gone from the student's list, so not in their badge.
    { id: "c-closed", status: "closed", tutorId: "u-2" },
  ]);
  h.threads.mockResolvedValue([{ id: "s-1" }]);
  h.tails.mockImplementation(async (column: string, ids: string[]) =>
    column === "conversationId" ? tails({ "c-open": 3, ...(ids.includes("c-closed") ? { "c-closed": 7 } : {}) }) : tails({ "s-1": 2 }),
  );
  h.broadcasts.mockResolvedValue([{ unread: 1 }, { unread: 0 }]);
});

describe("GET /api/chat/unread", () => {
  it("adds conversations, support threads and announcements into one number", async () => {
    const res = await GET();
    expect(await res.json()).toEqual({ unread: 3 + 2 + 1 });
  });

  it("reads ids only, and counts only the threads the viewer can still see", async () => {
    await GET();

    const query = h.conversations.mock.calls[0]![0];
    expect(query.select).toEqual({ id: true, status: true, tutorId: true });
    expect(query.take).toBe(50);
    expect(h.tails).toHaveBeenCalledWith("conversationId", ["c-open"], "u-1");
    expect(h.threads.mock.calls[0]![0].where).toEqual({
      kind: "support",
      participants: { some: { userId: "u-1", leftAt: null } },
    });
  });

  it("counts a tutor's closed thread, which stays in the tutor's list", async () => {
    h.user = { id: "u-2" };
    await GET();
    expect(h.tails).toHaveBeenCalledWith("conversationId", ["c-open", "c-closed"], "u-2");
  });

  it("counts no announcements or support where the Phase 7 tables are missing", async () => {
    h.tableReady.mockResolvedValue(false);
    h.threads.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const res = await GET();

    expect(await res.json()).toEqual({ unread: 3 });
    expect(h.broadcasts).not.toHaveBeenCalled();
  });

  it("uses the thread-mode list's own counts once reads come from Thread", async () => {
    h.authoritative.mockResolvedValue(true);
    h.listThreads.mockResolvedValue([{ unread: 4 }, { unread: 0 }, { unread: 2 }]);

    const res = await GET();

    expect(await res.json()).toEqual({ unread: 6 });
    expect(h.conversations).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    h.user = null;
    const res = await GET();
    expect(res.status).toBe(401);
  });
});

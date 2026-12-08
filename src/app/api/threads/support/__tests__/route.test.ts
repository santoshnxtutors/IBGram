import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Message operations" from a dashboard: the thread, its first message, and —
 * since the student page's path already did it — the hand-off to operations.
 * Before this the tutor's way in made no WorkItem and fired no event, so a
 * tutor's support request reached nobody until somebody browsed the inbox.
 */

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  thread: { count: vi.fn(), create: vi.fn() },
  message: { create: vi.fn() },
  $transaction: vi.fn(),
}));
const h = vi.hoisted(() => ({
  user: { id: "u-tutor", accountType: "tutor" } as { id: string; accountType: string } | null,
  route: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.user }));
vi.mock("@/lib/support/routing", () => ({ routeSupportMessage: h.route }));

const { POST } = await import("../route");

const request = (body: unknown) =>
  new Request("http://localhost/api/threads/support/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.user = { id: "u-tutor", accountType: "tutor" };
  db.thread.count.mockResolvedValue(0);
  db.thread.create.mockResolvedValue({ id: "t-new" });
  db.message.create.mockResolvedValue({ id: "m-1" });
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
  h.route.mockResolvedValue({ queued: true, assigneeId: null, reason: "no live support rule" });
});

describe("POST /api/threads/support", () => {
  it("hands the new thread to operations, as the tutor who wrote it", async () => {
    const res = await POST(request({ subject: "My payout has not arrived." }));

    expect(await res.json()).toEqual({ threadId: "t-new" });
    expect(h.route).toHaveBeenCalledWith({
      threadId: "t-new",
      writer: { id: "u-tutor", role: "tutor" },
      body: "My payout has not arrived.",
    });
  });

  it("routes only after the thread and its first message are written", async () => {
    await POST(request({ subject: "My payout has not arrived." }));

    const routed = h.route.mock.invocationCallOrder[0]!;
    expect(db.message.create.mock.invocationCallOrder[0]!).toBeLessThan(routed);
  });

  it("routes nothing it refused", async () => {
    db.thread.count.mockResolvedValue(3);
    const busy = await POST(request({ subject: "Another question for you." }));
    expect(busy.status).toBe(429);

    const short = await POST(request({ subject: "Hi" }));
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "Tell operations a little more about what you need." });

    h.user = null;
    const anonymous = await POST(request({ subject: "Is anybody there?" }));
    expect(anonymous.status).toBe(401);

    expect(h.route).not.toHaveBeenCalled();
  });
});

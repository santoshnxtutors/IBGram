import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** A tutor replying in their support thread used to get "Conversation not found." */

const state = vi.hoisted(() => ({ thread: { status: "active" } as { status: string } | null }));
const create = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => vi.fn(async () => ({ queued: true })));

vi.mock("@/lib/db", () => {
  const prisma = {
    conversation: { findUnique: vi.fn(async () => null) },
    thread: { findFirst: vi.fn(async () => state.thread), update: vi.fn(async () => ({})) },
    message: { create },
    user: { findUnique: vi.fn(async () => ({ accountType: "tutor" })) },
    $transaction: async (run: (tx: unknown) => unknown) => run(prisma),
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/support/routing", () => ({ routeSupportMessage: route }));
vi.mock("@/lib/threads/hub", () => ({ nudge: vi.fn() }));
vi.mock("@/lib/threads/dual-write", async (original) => ({
  ...(await original<typeof import("@/lib/threads/dual-write")>()),
  threadsTableReady: async () => true,
}));

const { postMessage } = await import("../service");

beforeEach(() => {
  vi.clearAllMocks();
  state.thread = { status: "active" };
  create.mockResolvedValue({
    id: "m-1",
    senderId: "u-tutor",
    body: "Still waiting",
    kind: "text",
    createdAt: new Date("2026-12-08T10:00:00Z"),
    readAt: null,
    deletedAt: null,
    replyTo: null,
  });
});

describe("postMessage on a support thread", () => {
  it("saves the message on the thread and queues it for operations", async () => {
    const result = await postMessage("u-tutor", "t-1", "Still waiting");

    expect("message" in result).toBe(true);
    expect(create.mock.calls[0]![0].data).toMatchObject({ threadId: "t-1", conversationId: null, senderId: "u-tutor" });
    expect(route).toHaveBeenCalledWith({ threadId: "t-1", writer: { id: "u-tutor", role: "tutor" }, body: "Still waiting" });
  });

  it("refuses somebody who has no seat in it, and a closed thread", async () => {
    state.thread = null;
    expect(await postMessage("u-other", "t-1", "hi")).toEqual({ error: "NOT_FOUND" });
    state.thread = { status: "closed" };
    expect(await postMessage("u-tutor", "t-1", "hi")).toEqual({ error: "This conversation is closed." });
    expect(create).not.toHaveBeenCalled();
  });
});

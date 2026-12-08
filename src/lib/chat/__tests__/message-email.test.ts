// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The email that tells somebody a chat message is waiting.
 *
 * It was sent on every message, inside the request: eight statements and an
 * SES round trip before the sender saw their line land, and at a few hundred
 * chatting families enough volume to fill the hourly cap receipts are counted
 * against. Now:
 *
 *   1. it goes after the response, never before it;
 *   2. one per thread per quiet period, however many lines follow;
 *   3. none while the recipient is in the thread.
 */

const h = vi.hoisted(() => ({
  tasks: [] as Array<() => unknown>,
  send: vi.fn(async () => ({ ok: true })),
  online: false,
}));

vi.mock("next/server", () => ({ after: (task: () => unknown) => void h.tasks.push(task) }));
// The body is the editable `message.new` template, rendered at send time; the
// helper's own test covers the rendering, this file covers when it is sent.
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: h.send }));
vi.mock("@/lib/chat/presence", () => ({
  markSeen: vi.fn(),
  presenceOf: () => ({ online: h.online, typing: false }),
}));
vi.mock("@/lib/chat/safety", () => ({ blockRefusal: async () => null }));
vi.mock("@/lib/threads/dual-write", () => ({
  mirrorConversation: vi.fn(),
  mirrorMessage: vi.fn(),
  mirrorStatus: vi.fn(),
  threadsAreAuthoritative: async () => false,
  threadsTableReady: async () => false,
}));
vi.mock("@/lib/threads/reads", () => ({ getThreadForUser: vi.fn(), listThreadsForUser: vi.fn() }));
vi.mock("@/lib/threads/hub", () => ({ nudge: vi.fn() }));
vi.mock("@/lib/studio/provision", () => ({ ensureStudioRoom: vi.fn() }));
vi.mock("@/lib/uploads", () => ({ writeUpload: vi.fn(), UploadTooLargeError: class extends Error {} }));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/db", () => {
  const person = (id: string, email: string) => ({ id, firstName: id, lastName: null, email, avatarUrl: null });
  const message = {
    id: "m-1",
    senderId: "u-student",
    body: "hello",
    kind: "text",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    createdAt: new Date("2026-11-30T12:00:00.000Z"),
    readAt: null,
    deletedAt: null,
    replyToId: null,
    replyTo: null,
  };
  const tx = { message: { create: async () => message }, conversation: { update: async () => ({}) } };
  const prisma = {
    conversation: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        studentId: "u-student",
        tutorId: "u-tutor",
        status: "active",
        student: person("u-student", "family@example.com"),
        tutor: person("u-tutor", "tutor@example.com"),
      }),
    },
    $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
  };
  return { prisma, default: prisma };
});

let postMessage: (typeof import("../service"))["postMessage"];

beforeEach(async () => {
  h.tasks.length = 0;
  h.send.mockClear();
  h.online = false;
  vi.useRealTimers();
  // The quiet period is process memory: a fresh module per test.
  vi.resetModules();
  ({ postMessage } = await import("../service"));
});

describe("the chat email", () => {
  it("is sent after the response, not before it", async () => {
    const result = await postMessage("u-student", "c-1", "hello");

    expect("message" in result).toBe(true);
    expect(h.send, "the request waited for SES").not.toHaveBeenCalled();
    expect(h.tasks).toHaveLength(1);

    await h.tasks[0]!();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "tutor@example.com",
        eventType: "message.first",
        templateKey: "message.new",
        variables: expect.objectContaining({ senderRole: "student", threadUrl: expect.stringContaining("/tutor/messages/?c=c-1") }),
      }),
    );
  });

  it("goes once per thread per quiet period, however many lines follow", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));

    await postMessage("u-student", "c-1", "one");
    await postMessage("u-student", "c-1", "two");
    await postMessage("u-student", "c-1", "three");
    expect(h.tasks).toHaveLength(1);

    // Another thread is another conversation to be told about.
    await postMessage("u-student", "c-2", "elsewhere");
    expect(h.tasks).toHaveLength(2);

    vi.setSystemTime(new Date("2026-11-30T12:16:00.000Z"));
    await postMessage("u-student", "c-1", "later");
    expect(h.tasks).toHaveLength(3);
  });

  it("is not sent while the recipient is in the thread", async () => {
    h.online = true;

    await postMessage("u-student", "c-1", "hello");

    expect(h.tasks).toEqual([]);
  });
});

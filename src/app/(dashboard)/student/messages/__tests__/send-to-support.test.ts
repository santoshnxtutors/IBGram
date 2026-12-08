import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A student message to support must reach operations: one open WorkItem per
 * thread (a burst is one queue row) and a `support.message` event per message.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = vi.hoisted(() => ({
  thread: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  message: { create: vi.fn() },
  workItem: { count: vi.fn(), create: vi.fn() },
  // The shared support router (src/lib/support/routing.ts) reads the routing
  // rules first; with none live the WorkItem waits unassigned, as it did here.
  routingRule: { findMany: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));
const h = vi.hoisted(() => ({ getServerUser: vi.fn(), dispatchEvent: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));

const { sendToSupport } = await import("../actions");

const BODY = "My class link is not working today.";

function existingThread() {
  db.thread.findMany.mockResolvedValue([
    {
      id: "th-1",
      kind: "support",
      status: "active",
      createdAt: new Date("2026-12-01"),
      participants: [{ userId: "u-s-1", role: "student", invisible: false, leftAt: null }],
    },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "u-s-1", accountType: "student" });
  h.dispatchEvent.mockResolvedValue({ error: null });
  db.workItem.count.mockResolvedValue(0);
  db.workItem.create.mockResolvedValue({ id: "w-1" });
  db.routingRule.findMany.mockResolvedValue([]);
  db.auditLog.create.mockResolvedValue({ id: "a-1" });
  db.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === "function" ? arg(db) : Promise.all(arg as Promise<unknown>[]),
  );
  db.thread.create.mockResolvedValue({ id: "th-new" });
});

describe("sendToSupport routes to operations", () => {
  it("queues a WorkItem and dispatches when a new thread is opened", async () => {
    db.thread.findMany.mockResolvedValue([]);
    const result = await sendToSupport({ body: BODY });

    expect(result.ok).toBe(true);
    expect(db.workItem.create).toHaveBeenCalledTimes(1);
    expect(db.workItem.create.mock.calls[0]![0].data).toMatchObject({
      type: "followup",
      subjectType: "Thread",
      subjectId: "th-new",
      status: "open",
    });
    expect(h.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "support.message", subjectType: "Thread", subjectId: "th-new" }),
    );
    // Still named for templates written against the student-only event.
    expect(h.dispatchEvent.mock.calls[0]![0].payload).toMatchObject({ studentId: "u-s-1", writerRole: "student" });
    // Due when the inbox's badge turns "due", so the queue and the badge agree.
    const due = db.workItem.create.mock.calls[0]![0].data.dueAt as Date;
    expect(due).toBeInstanceOf(Date);
  });

  it("queues a WorkItem for a follow-up message when none is open", async () => {
    existingThread();
    await sendToSupport({ body: BODY });

    expect(db.workItem.create.mock.calls[0]![0].data.subjectId).toBe("th-1");
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("does not stack WorkItems while one is open, but still dispatches", async () => {
    existingThread();
    db.workItem.count.mockResolvedValue(1);
    await sendToSupport({ body: BODY });

    expect(db.workItem.count.mock.calls[0]![0].where).toMatchObject({
      subjectType: "Thread",
      subjectId: "th-1",
      status: "open",
    });
    expect(db.workItem.create).not.toHaveBeenCalled();
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("does not fail a committed send when the WorkItem write breaks", async () => {
    existingThread();
    db.workItem.create.mockRejectedValue(new Error("connection reset"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendToSupport({ body: BODY });

    expect(result.ok).toBe(true);
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

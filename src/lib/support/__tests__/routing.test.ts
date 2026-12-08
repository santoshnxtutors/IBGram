import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A message to support becomes owned work: one open WorkItem per thread,
 * handed out by the `support` routing rules to somebody who can reply, due
 * when the inbox's badge turns "due" — and never a failed send.
 */

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  workItem: { count: vi.fn(), create: vi.fn(), groupBy: vi.fn(), findFirst: vi.fn() },
  routingRule: { findMany: vi.fn() },
  staffMember: { findMany: vi.fn() },
  threadParticipant: { createMany: vi.fn() },
  auditLog: { create: vi.fn() },
}));
const h = vi.hoisted(() => ({ dispatchEvent: vi.fn(), raiseNotification: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));
vi.mock("@/lib/notify", () => ({ raiseNotification: h.raiseNotification }));

const { routeSupportMessage } = await import("../routing");

const NOW = new Date("2026-12-08T09:00:00Z");

function staff(id: string, level: string, over: Record<string, unknown> = {}) {
  return {
    id,
    userId: `u-${id}`,
    level,
    status: "active",
    onDutyUntil: null,
    queuePaused: false,
    skills: [],
    memberships: [],
    grants: [],
    ...over,
  };
}

function rule(over: Record<string, unknown> = {}) {
  return {
    id: "r-support",
    name: "Support desk",
    surface: "support",
    priority: 100,
    match: {},
    strategy: "least-loaded",
    targetTeamId: null,
    targetStaffId: null,
    enabled: true,
    ...over,
  };
}

const route = (role: "student" | "tutor" = "tutor") =>
  routeSupportMessage({ threadId: "t-1", writer: { id: "u-writer", role }, body: "My class link is broken.", now: NOW });

beforeEach(() => {
  vi.clearAllMocks();
  db.workItem.count.mockResolvedValue(0);
  db.workItem.create.mockResolvedValue({ id: "w-1" });
  db.workItem.groupBy.mockResolvedValue([]);
  db.workItem.findFirst.mockResolvedValue(null);
  db.routingRule.findMany.mockResolvedValue([rule()]);
  db.staffMember.findMany.mockResolvedValue([staff("s-op", "operator"), staff("s-view", "viewer")]);
  db.threadParticipant.createMany.mockResolvedValue({ count: 1 });
  db.auditLog.create.mockResolvedValue({ id: "a-1" });
  h.dispatchEvent.mockResolvedValue({ error: null });
  h.raiseNotification.mockResolvedValue({ created: 1, duplicates: 0, error: null });
});

describe("routeSupportMessage", () => {
  it("assigns the WorkItem by the support rule, due when the SLA badge turns due", async () => {
    const result = await route();

    expect(result).toMatchObject({ queued: true, assigneeId: "s-op" });
    expect(db.routingRule.findMany.mock.calls[0]![0].where).toEqual({ surface: "support", enabled: true });
    const data = db.workItem.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      type: "followup",
      title: "Tutor wrote to IBGram support",
      subjectType: "Thread",
      subjectId: "t-1",
      status: "open",
      assigneeId: "s-op",
    });
    expect(data.dueAt).toEqual(new Date(NOW.getTime() + 240 * 60_000));
  });

  it("never hands a conversation to somebody who cannot reply in it", async () => {
    // The viewer is less loaded, and would win least-loaded if it counted.
    db.workItem.groupBy.mockResolvedValue([{ assigneeId: "s-op", _count: { _all: 9 } }]);

    await route();

    expect(db.workItem.create.mock.calls[0]![0].data.assigneeId).toBe("s-op");
  });

  it("counts a granted convos.send, and ignores an expired one", async () => {
    db.staffMember.findMany.mockResolvedValue([
      staff("s-granted", "viewer", { grants: [{ capability: "convos.send", expiresAt: null }] }),
      staff("s-expired", "viewer", { grants: [{ capability: "convos.send", expiresAt: new Date("2026-01-01") }] }),
    ]);

    await route();

    expect(db.workItem.create.mock.calls[0]![0].data.assigneeId).toBe("s-granted");
  });

  it("seats the assignee visibly and tells them", async () => {
    await route();

    expect(db.threadParticipant.createMany).toHaveBeenCalledWith({
      data: [{ threadId: "t-1", userId: "u-s-op", role: "staff", invisible: false }],
      skipDuplicates: true,
    });
    expect(h.raiseNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "work.assigned", href: "/admin/conversations/t-1/", subjectId: "w-1" }),
      ["s-op"],
    );
    expect(db.auditLog.create.mock.calls[0]![0].data).toMatchObject({
      actorId: null,
      action: "support.routed",
      entityType: "Thread",
      entityId: "t-1",
    });
  });

  it("continues round-robin from whoever took the last support conversation", async () => {
    db.routingRule.findMany.mockResolvedValue([rule({ strategy: "round-robin" })]);
    db.staffMember.findMany.mockResolvedValue([staff("s-a", "operator"), staff("s-b", "operator")]);
    db.workItem.findFirst.mockResolvedValue({ assigneeId: "s-a" });

    await route();

    expect(db.workItem.create.mock.calls[0]![0].data.assigneeId).toBe("s-b");
  });

  it("leaves the work unassigned, visibly, when no support rule is live", async () => {
    db.routingRule.findMany.mockResolvedValue([]);

    const result = await route("student");

    expect(result).toMatchObject({ queued: true, assigneeId: null });
    expect(db.workItem.create.mock.calls[0]![0].data).toMatchObject({
      assigneeId: null,
      title: "Student wrote to IBGram support",
    });
    expect(db.threadParticipant.createMany).not.toHaveBeenCalled();
    expect(db.auditLog.create.mock.calls[0]![0].data.action).toBe("support.unrouted");
  });

  it("still queues where the routing table has not been migrated", async () => {
    db.routingRule.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const result = await route();

    expect(result.queued).toBe(true);
    expect(db.workItem.create.mock.calls[0]![0].data.assigneeId).toBeNull();
  });

  it("does not stack WorkItems while one is open, but still tells operations", async () => {
    db.workItem.count.mockResolvedValue(1);

    const result = await route();

    expect(result).toMatchObject({ queued: false, reason: "already queued" });
    expect(db.workItem.create).not.toHaveBeenCalled();
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("emits support.message for a tutor too, naming the writer by role", async () => {
    await route("tutor");

    expect(h.dispatchEvent).toHaveBeenCalledWith({
      type: "support.message",
      subjectType: "Thread",
      subjectId: "t-1",
      payload: {
        threadId: "t-1",
        writerRole: "tutor",
        tutorId: "u-writer",
        body: "My class link is broken.",
        href: "/admin/conversations/t-1/",
      },
    });
  });

  it("never fails the send when the queue write breaks", async () => {
    db.workItem.create.mockRejectedValue(new Error("connection reset"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await route();

    expect(result).toMatchObject({ queued: false, reason: "could not queue" });
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});

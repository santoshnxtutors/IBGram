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
  // The phase17 roles are seeded.
  accessRole: { count: vi.fn(async () => 10) },
  threadParticipant: { createMany: vi.fn() },
  auditLog: { create: vi.fn() },
}));
const h = vi.hoisted(() => ({ dispatchEvent: vi.fn(), raiseNotification: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));
vi.mock("@/lib/notify", () => ({ raiseNotification: h.raiseNotification }));

const { routeSupportMessage } = await import("../routing");
const { DEFAULT_ROLE_FOR_LEVEL, defaultRoleCapabilities } = await import("@/app/admin/_lib/capabilities");

const NOW = new Date("2026-12-08T09:00:00Z");

/** A role row as the select returns it. */
const role = (roleId: string) => ({ id: roleId, name: roleId, capabilities: [...defaultRoleCapabilities(roleId)], archivedAt: null });

/** A staff row holding the role the phase17 migration gives their level, unless `over` says otherwise. */
function staff(id: string, level: string, over: Record<string, unknown> = {}) {
  const roleId = DEFAULT_ROLE_FOR_LEVEL[level as keyof typeof DEFAULT_ROLE_FOR_LEVEL];
  return {
    id,
    userId: `u-${id}`,
    level,
    status: "active",
    onDutyUntil: null,
    queuePaused: false,
    skills: [],
    memberships: [],
    role: roleId ? role(roleId) : null,
    grants: [],
    ...over,
  };
}

/** The same row read before phase17: no role column, no grant effect. */
function legacy(row: ReturnType<typeof staff>) {
  const { role: _role, ...rest } = row;
  return rest;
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
    // Read only at L3 (what phase17 makes of a viewer): a legacy viewer's ceiling
    // clips convos.send, so the grant only counts at a level that may hold it.
    const readOnly = { role: role("role_read_only") };
    db.staffMember.findMany.mockResolvedValue([
      staff("s-granted", "operator", { ...readOnly, grants: [{ capability: "convos.send", expiresAt: null }] }),
      staff("s-expired", "operator", { ...readOnly, grants: [{ capability: "convos.send", expiresAt: new Date("2026-01-01") }] }),
      staff("s-clipped", "viewer", { grants: [{ capability: "convos.send", expiresAt: null }] }),
    ]);
    // The busiest of the three: it wins only if the other two are rightly left out.
    db.workItem.groupBy.mockResolvedValue([{ assigneeId: "s-granted", _count: { _all: 9 } }]);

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

  it("lets the role decide who may reply, not the level", async () => {
    // The L1 is idle, but holds Content & SEO: no convos.send.
    db.staffMember.findMany.mockResolvedValue([
      staff("s-lead", "lead", { role: role("role_content_seo") }),
      staff("s-desk", "operator", { role: role("role_support") }),
    ]);
    db.workItem.groupBy.mockResolvedValue([{ assigneeId: "s-desk", _count: { _all: 9 } }]);

    await route();

    expect(db.workItem.create.mock.calls[0]![0].data.assigneeId).toBe("s-desk");
    expect(db.staffMember.findMany.mock.calls[0]![0].select).toHaveProperty("role");
  });

  it("keeps routing before the phase17 migration, on each level's default role", async () => {
    const missingColumn = Object.assign(new Error("The column `StaffMember.roleId` does not exist"), { code: "P2022" });
    db.staffMember.findMany
      .mockRejectedValueOnce(missingColumn)
      .mockResolvedValueOnce([legacy(staff("s-view", "viewer")), legacy(staff("s-op", "operator"))]);

    const result = await route();

    expect(result).toMatchObject({ queued: true, assigneeId: "s-op" });
    const retry = db.staffMember.findMany.mock.calls[1]![0].select;
    expect(retry).not.toHaveProperty("role");
    expect(retry.grants).toEqual({ select: { capability: true, expiresAt: true } });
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

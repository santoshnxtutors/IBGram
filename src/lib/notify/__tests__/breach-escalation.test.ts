import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The breach sweep's escalation, end to end.
 *
 * `sweepBreaches` already stamped the breach and already resolved who it
 * escalates to; the notice itself had nowhere to go, so the escalation reached
 * nobody. This covers the wiring rather than the pieces — the real notify
 * module runs here, only the database is mocked — because the failure modes
 * live in the ORDER of the three writes:
 *
 *   1. the notice goes to the target `escalationTarget()` resolved, and to
 *      every lead when it resolved nobody;
 *   2. a sweep that lost the stamp race announces nothing;
 *   3. a notification that cannot be written does not cost us the stamp.
 */

const db = vi.hoisted(() => ({
  lead: { findMany: vi.fn(), updateMany: vi.fn() },
  auditLog: { create: vi.fn() },
  notification: { findMany: vi.fn(), createMany: vi.fn() },
  staffMember: { findFirst: vi.fn(), findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { sweepBreaches } = await import("@/lib/leads/breach");

const NOW = new Date("2026-11-11T15:00:00Z");
const DUE = new Date("2026-11-11T14:30:00Z");

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: "lead-1",
    ownerId: "owner-1",
    slaDueAt: DUE,
    firstResponseAt: null,
    slaBreachedAt: null,
    closedAt: null,
    slaPolicy: {
      id: "policy-1",
      stage: "new",
      minutes: 30,
      businessHoursOnly: false,
      escalateToId: "escalate-to-me",
      enabled: true,
    },
    owner: { id: "owner-1", memberships: [{ team: { leadId: "team-lead-1" } }] },
    ...overrides,
  };
}

/** The metadata of the single audit row the sweep wrote. */
function auditMetadata(): Record<string, unknown> {
  return db.auditLog.create.mock.calls[0]![0].data.metadata;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.lead.findMany.mockResolvedValue([candidate()]);
  db.lead.updateMany.mockResolvedValue({ count: 1 });
  db.auditLog.create.mockResolvedValue({ id: "audit-1" });
  db.notification.findMany.mockResolvedValue([]);
  db.notification.createMany.mockResolvedValue({ count: 1 });
  db.staffMember.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
  }));
  db.staffMember.findMany.mockResolvedValue([{ id: "lead-a" }, { id: "lead-b" }]);
});

describe("a breach notifies the escalation target", () => {
  it("writes the notice to the person the policy names", async () => {
    const result = await sweepBreaches(NOW);

    expect(result).toMatchObject({ breached: 1, escalated: 1 });
    expect(db.notification.createMany.mock.calls[0]![0].data).toEqual([
      {
        staffId: "escalate-to-me",
        kind: "lead.sla_breached",
        title: "A lead went unanswered past its SLA",
        body:
          "The reply deadline passed at 2026-11-11 14:30 UTC and nobody has answered. " +
          "Answer it, or hand it to somebody who can.",
        href: "/admin/demand?focus=lead-1",
        priority: "urgent",
        subjectType: "Lead",
        subjectId: "lead-1",
      },
    ]);
  });

  it("falls back to the owner's team lead when the policy names nobody", async () => {
    db.lead.findMany.mockResolvedValue([candidate({ slaPolicy: null })]);
    await sweepBreaches(NOW);
    expect(db.notification.createMany.mock.calls[0]![0].data[0].staffId).toBe("team-lead-1");
  });

  it("notifies every lead when there is no target at all", async () => {
    // The spec's rule for a null target. Dropping it here is how a breach on
    // an unowned lead goes unnoticed — which is the bug this stream fixes.
    db.lead.findMany.mockResolvedValue([candidate({ slaPolicy: null, owner: null, ownerId: null })]);

    const result = await sweepBreaches(NOW);

    expect(db.notification.createMany.mock.calls[0]![0].data.map((r: { staffId: string }) => r.staffId)).toEqual([
      "lead-a",
      "lead-b",
    ]);
    // `escalated` counts NAMED escalations, so a fan-out leaves it at zero —
    // and the notice still went out. Those two facts are independent.
    expect(result).toMatchObject({ breached: 1, escalated: 0 });
    expect(db.lead.updateMany.mock.calls[0]![0].data.escalatedAt).toBeNull();
  });

  it("records who was told on the audit row the sweep already writes", async () => {
    await sweepBreaches(NOW);
    expect(auditMetadata()).toMatchObject({
      escalatedTo: "escalate-to-me",
      escalationScope: "named",
      notifiedStaffIds: ["escalate-to-me"],
      notificationsCreated: 1,
      notificationError: null,
    });
  });
});

describe("the notification cannot damage the sweep", () => {
  it("still stamps the breach when the notice cannot be written", async () => {
    db.notification.createMany.mockRejectedValue(new Error("connection terminated"));

    const result = await sweepBreaches(NOW);

    expect(result).toMatchObject({ scanned: 1, breached: 1, escalated: 1, leadIds: ["lead-1"] });
    expect(db.lead.updateMany).toHaveBeenCalledTimes(1);
    expect(auditMetadata()).toMatchObject({
      notificationsCreated: 0,
      notificationError: "connection terminated",
    });
  });

  it("stamps every remaining lead after one lead's notice fails", async () => {
    // A throw out of the notify call would abandon the rest of the pass, so a
    // single unavailable inbox would stop breaches being recorded at all.
    db.lead.findMany.mockResolvedValue([candidate(), candidate({ id: "lead-2" })]);
    db.notification.createMany.mockRejectedValueOnce(new Error("connection terminated"));

    const result = await sweepBreaches(NOW);

    expect(result.leadIds).toEqual(["lead-1", "lead-2"]);
    expect(db.lead.updateMany).toHaveBeenCalledTimes(2);
  });

  it("stays silent when another sweep stamped the lead first", async () => {
    // The guarded updateMany is what makes the sweep idempotent. If the notice
    // were raised regardless, running the sweep twice would escalate twice.
    db.lead.updateMany.mockResolvedValue({ count: 0 });

    const result = await sweepBreaches(NOW);

    expect(result).toMatchObject({ breached: 0, escalated: 0 });
    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("writes no second notice for a breach already announced", async () => {
    db.notification.findMany.mockResolvedValue([
      { staffId: "escalate-to-me", kind: "lead.sla_breached", subjectType: "Lead", subjectId: "lead-1" },
    ]);

    await sweepBreaches(NOW);

    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect(auditMetadata()).toMatchObject({ notificationsCreated: 0, notificationError: null });
  });
});

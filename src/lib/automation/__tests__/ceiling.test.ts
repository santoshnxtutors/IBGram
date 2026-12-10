import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The hourly ceiling and the auto-disable it triggers.
 *
 * Three things have to hold, and the middle one is the one that is easy to
 * lose in a refactor:
 *
 *   1. crossing the ceiling switches the rule off AND raises something urgent,
 *      because off-and-silent is a rule that stays off until somebody notices
 *      a week of missing follow-ups;
 *   2. the disable is guarded in the WHERE, so a second worker racing on the
 *      same rule writes nothing at all -- not a second disable, and above all
 *      not a second round of notifications;
 *   3. a rule under its ceiling is left completely alone.
 */

const db = vi.hoisted(() => ({
  automationRun: { count: vi.fn() },
  automationRule: { updateMany: vi.fn(), findUnique: vi.fn() },
  staffMember: { findMany: vi.fn() },
  notification: { createMany: vi.fn() },
  // The phase17 roles are seeded.
  accessRole: { count: vi.fn(async () => 10) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { tripCeiling, withinCeiling } = await import("@/lib/automation/ceiling");

const NOW = new Date("2026-11-12T11:00:00Z");

/** The single notification payload the trip wrote. */
function notified(): Record<string, unknown>[] {
  return db.notification.createMany.mock.calls[0]![0].data;
}

/** The WHERE the guarded disable ran with. */
function disableWhere(): Record<string, unknown> {
  return db.automationRule.updateMany.mock.calls[0]![0].where;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.automationRun.count.mockResolvedValue(0);
  db.automationRule.updateMany.mockResolvedValue({ count: 1 });
  db.automationRule.findUnique.mockResolvedValue({ name: "Unanswered lead at 2h" });
  db.staffMember.findMany.mockResolvedValue([
    { id: "staff-owner", level: "owner", grants: [], role: null },
    { id: "staff-lead", level: "lead", grants: [], role: { capabilities: ["automation.manage"] } },
  ]);
  db.notification.createMany.mockResolvedValue({ count: 2 });
});

describe("withinCeiling", () => {
  it("counts only the runs inside the rolling hour ending at now", async () => {
    db.automationRun.count.mockResolvedValue(12);

    const result = await withinCeiling("rule-1", 100, NOW);

    expect(result).toEqual({ ok: true, used: 12 });
    expect(db.automationRun.count).toHaveBeenCalledWith({
      where: {
        ruleId: "rule-1",
        dryRun: false,
        status: { notIn: ["skipped", "ceiling"] },
        startedAt: { gte: new Date("2026-11-12T10:00:00Z") },
      },
    });
  });

  it("does not count a run whose conditions did not match", async () => {
    /**
     * Found by running the engine against live data, not by any test.
     *
     *   Tutor profile reminder (3 days)   ceiling 50   runs 51   skipped 50
     *
     * Fifty rows whose conditions did not match consumed the whole allowance.
     * The sweep tripped at row 51 of 94, so the tutors at positions 51-94 —
     * who may well have been the ones that matched — were never looked at. In
     * live mode crossing the ceiling DISABLES the rule and pages the oversight
     * group, so the rule would switch itself off, permanently, for doing
     * nothing at all.
     *
     * It is also self-concealing: "rule auto-disabled, ceiling crossed" reads
     * as a safety rail working correctly, which is why it survived a review,
     * a full test suite and a clean production build.
     *
     * `ceiling` is excluded for a separate reason: counting the trip record
     * toward the thing that trips it is circular.
     */
    await withinCeiling("rule-1", 50, NOW);

    const where = db.automationRun.count.mock.calls.at(-1)![0].where;
    expect(
      where.status,
      "the ceiling is counting evaluations that took no action",
    ).toEqual({ notIn: ["skipped", "ceiling"] });
  });

  it("still counts a run whose action failed", async () => {
    // A failed action did something — it sent the email that bounced. That is
    // exactly what a ceiling is for, so narrowing the count must not have
    // excluded it.
    await withinCeiling("rule-1", 50, NOW);

    const excluded: string[] = db.automationRun.count.mock.calls.at(-1)![0].where.status.notIn;
    for (const status of ["ok", "failed", "looped", "killed"]) {
      expect(excluded, `${status} runs stopped counting toward the ceiling`).not.toContain(status);
    }
  });

  it("counts each mode against its own budget, not both together", async () => {
    /**
     * The ceiling bounds REAL actions, and a dry run takes none. Counting both
     * modes together let a dry-run week exhaust the allowance of a rule that
     * had never actually done anything — and then trip it, disabling the rule
     * and paging the oversight group during exactly the week that was supposed
     * to produce evidence without consequences.
     */
    db.automationRun.count.mockResolvedValue(5);

    await withinCeiling("rule-1", 100, NOW, false);
    expect(db.automationRun.count).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ ruleId: "rule-1", dryRun: false }),
    });

    await withinCeiling("rule-1", 100, NOW, true);
    expect(db.automationRun.count).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ ruleId: "rule-1", dryRun: true }),
    });
  });

  it("permits exactly the ceiling many runs, then refuses", async () => {
    db.automationRun.count.mockResolvedValue(99);
    expect(await withinCeiling("rule-1", 100, NOW)).toEqual({ ok: true, used: 99 });

    db.automationRun.count.mockResolvedValue(100);
    expect(await withinCeiling("rule-1", 100, NOW)).toEqual({ ok: false, used: 100 });
  });

  it("treats a ceiling of zero as a rule that may not run", async () => {
    expect(await withinCeiling("rule-1", 0, NOW)).toEqual({ ok: false, used: 0 });
  });

  it("writes nothing while the rule stays under its ceiling", async () => {
    db.automationRun.count.mockResolvedValue(3);

    await withinCeiling("rule-1", 100, NOW);

    expect(db.automationRule.updateMany).not.toHaveBeenCalled();
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });
});

describe("tripCeiling", () => {
  it("disables the rule with a reason an operator can read", async () => {
    await tripCeiling("rule-1", 100, NOW);

    const call = db.automationRule.updateMany.mock.calls[0]![0];
    expect(call.data.enabled).toBe(false);
    expect(call.data.autoDisabledAt).toEqual(NOW);
    expect(call.data.autoDisabledReason).toContain("100");
    expect(call.data.autoDisabledReason).toContain(NOW.toISOString());
  });

  it("guards the disable in the WHERE rather than in a surrounding check", async () => {
    await tripCeiling("rule-1", 100, NOW);

    expect(disableWhere()).toEqual({ id: "rule-1", enabled: true });
  });

  it("raises an urgent notification naming the rule, for every overseer", async () => {
    await tripCeiling("rule-1", 100, NOW);

    const rows = notified();
    expect(rows.map((row) => row.staffId)).toEqual(["staff-owner", "staff-lead"]);
    for (const row of rows) {
      expect(row.priority).toBe("urgent");
      expect(row.kind).toBe("automation.ceiling_tripped");
      expect(row.title).toContain("Unanswered lead at 2h");
      expect(row.subjectType).toBe("AutomationRule");
      expect(row.subjectId).toBe("rule-1");
    }
  });

  it("notifies whoever holds automation.manage by role and grants, never by level alone or through a block", async () => {
    db.staffMember.findMany.mockResolvedValue([
      { id: "staff-owner", level: "owner", grants: [], role: null },
      // An L1 whose role has no automation.manage.
      { id: "staff-content", level: "lead", grants: [], role: { capabilities: ["people.view"] } },
      // A block beats the role.
      {
        id: "staff-blocked",
        level: "lead",
        grants: [{ capability: "automation.manage", expiresAt: null, effect: "deny" }],
        role: { capabilities: ["automation.manage"] },
      },
      // An L2 whose role holds it, with no grant row at all.
      { id: "staff-l2", level: "manager", grants: [], role: { capabilities: ["automation.manage"] } },
      // An L3 granted it: above their level's ceiling, so it does not apply.
      {
        id: "staff-l3",
        level: "operator",
        grants: [{ capability: "automation.manage", expiresAt: null, effect: "allow" }],
        role: null,
      },
    ]);

    await tripCeiling("rule-1", 100, NOW);

    expect(db.staffMember.findMany.mock.calls[0]![0].where).toEqual({ status: "active" });
    expect(notified().map((row) => row.staffId)).toEqual(["staff-owner", "staff-l2"]);
  });

  it("writes nothing when a concurrent trip already disabled the rule", async () => {
    // What the guarded `updateMany` reports when the other worker won: the row
    // no longer matches `enabled: true`.
    db.automationRule.updateMany.mockResolvedValue({ count: 0 });

    await tripCeiling("rule-1", 100, NOW);

    expect(db.staffMember.findMany).not.toHaveBeenCalled();
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("still disables the rule when there is nobody to notify", async () => {
    db.staffMember.findMany.mockResolvedValue([]);

    await tripCeiling("rule-1", 100, NOW);

    expect(db.automationRule.updateMany).toHaveBeenCalledTimes(1);
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("does not let a failed notification unwind the disable", async () => {
    db.notification.createMany.mockRejectedValue(new Error("notification table is gone"));

    await expect(tripCeiling("rule-1", 100, NOW)).resolves.toBeUndefined();
    expect(db.automationRule.updateMany).toHaveBeenCalledTimes(1);
  });

  it("reports a disable that could not be written, rather than claiming success", async () => {
    db.automationRule.updateMany.mockRejectedValue(new Error("connection closed"));

    await expect(tripCeiling("rule-1", 100, NOW)).rejects.toThrow("connection closed");
  });
});

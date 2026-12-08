import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Action, ParsedRule, RunContext, RunStep } from "../types";

vi.mock("server-only", () => ({}));

/**
 * `wait N` really delays what follows it, and a condition trigger fires on the
 * false -> true edge only.
 *
 * The executor (`../actions`) is mocked, as in `dry-run.test.ts`: what is under
 * test is the runner holding and resuming actions, and the sweep deciding when
 * a condition rule fires. The conditions evaluator is the real one.
 */

const h = vi.hoisted(() => ({
  runAction: vi.fn(
    async (action: { type: string }, ctx: { dryRun: boolean }): Promise<RunStep> =>
      ctx.dryRun
        ? { index: 0, action: action.type as Action["type"], status: "would", detail: `would ${action.type}` }
        : { index: 0, action: action.type as Action["type"], status: "done", detail: `did ${action.type}` },
  ),
  tableReady: vi.fn(async () => true),
  killed: vi.fn(async () => false),
}));

const db = vi.hoisted(() => ({
  automationRun: { create: vi.fn(async () => ({ id: "run_1" })), update: vi.fn(async () => ({ id: "run_1" })) },
  automationRule: { updateMany: vi.fn(async () => ({ count: 1 })), findMany: vi.fn() },
  automationWait: {
    create: vi.fn(async () => ({ id: "wait_1" })),
    findMany: vi.fn(),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  },
  automationConditionState: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
    upsert: vi.fn(async () => ({})),
    createMany: vi.fn(async () => ({ count: 0 })),
  },
  lead: { findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.tableReady }));
vi.mock("../actions", () => ({ runAction: h.runAction }));
vi.mock("../kill-switch", () => ({ automationKilled: h.killed }));
vi.mock("../ceiling", () => ({ withinCeiling: async () => ({ ok: true, used: 1 }), tripCeiling: async () => {} }));
vi.mock("../loop-guard", () => ({ exceedsHopLimit: (hop: number) => hop >= 3, nextHop: async () => 0 }));

const { resumeHeld, runRule } = await import("../run");
const { sweepAutomationWaits, sweepConditionRules } = await import("../sweeps");

const NOW = new Date("2026-03-04T10:00:00.000Z");
const NOTIFY: Action = { type: "notify", title: "Still unanswered", priority: "normal" };
const WITH_WAIT: Action[] = [{ type: "assign", strategy: "round-robin" }, { type: "wait", minutes: 30 }, NOTIFY];

function rule(overrides: Partial<ParsedRule> = {}): ParsedRule {
  return {
    id: "rule_1",
    name: "Chase an unanswered lead",
    trigger: { kind: "event", event: "lead.created" },
    conditions: {},
    actions: WITH_WAIT,
    enabled: true,
    dryRun: false,
    hourlyCeiling: 100,
    ...overrides,
  };
}

function ctx(overrides: Partial<RunContext> = {}): RunContext {
  return {
    ruleId: "rule_1",
    subjectType: "Lead",
    subjectId: "lead_9",
    subject: {},
    dryRun: false,
    hop: 1,
    parentRunId: "run_parent",
    now: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.tableReady.mockResolvedValue(true);
  h.killed.mockResolvedValue(false);
  db.automationWait.deleteMany.mockResolvedValue({ count: 1 });
  db.automationRule.updateMany.mockResolvedValue({ count: 1 });
});

describe("a live wait", () => {
  it("runs what comes before it and holds what comes after it", async () => {
    const result = await runRule(rule(), ctx());

    expect(result.status).toBe("ok");
    expect(h.runAction).toHaveBeenCalledTimes(1);
    expect(h.runAction.mock.calls[0][0]).toMatchObject({ type: "assign" });
    expect(result.steps.map((step) => [step.index, step.action, step.status])).toEqual([
      [0, "assign", "done"],
      [1, "wait", "done"],
      [2, "notify", "skipped"],
    ]);
    expect(result.steps[2].detail).toContain("Held by the wait");

    const held = db.automationWait.create.mock.calls[0][0].data;
    expect(held).toMatchObject({
      ruleId: "rule_1",
      runId: "run_1",
      subjectType: "Lead",
      subjectId: "lead_9",
      actions: [NOTIFY],
      fromIndex: 2,
      hop: 1,
      parentRunId: "run_parent",
    });
    expect(held.resumeAt).toEqual(new Date("2026-03-04T10:30:00.000Z"));
  });

  it("opens its run row before the first action, so the actions can name it", async () => {
    let seen: string | null | undefined;
    h.runAction.mockImplementationOnce(async (action: { type: string }, passed: { runId?: string | null }) => {
      seen = passed.runId;
      return { index: 0, action: action.type as Action["type"], status: "done" };
    });

    const result = await runRule(rule({ actions: [NOTIFY] }), ctx());

    expect(seen).toBe("run_1");
    expect(result.runId).toBe("run_1");
    expect(db.automationRun.create.mock.invocationCallOrder[0]).toBeLessThan(h.runAction.mock.invocationCallOrder[0]);
    // Opened as unfinished, closed with the real outcome.
    expect(db.automationRun.create.mock.calls[0][0].data).toMatchObject({ status: "failed", hop: 1, parentRunId: "run_parent" });
    const closed = db.automationRun.update.mock.calls[0][0];
    expect(closed.where).toEqual({ id: "run_1" });
    expect(closed.data).toMatchObject({ status: "ok", error: null });
    expect(closed.data.finishedAt).toBeInstanceOf(Date);
  });

  it("fails, and runs nothing after it, before the migration has made somewhere to hold them", async () => {
    h.tableReady.mockResolvedValue(false);

    const result = await runRule(rule(), ctx());

    expect(result.status).toBe("failed");
    expect(result.error).toContain("migration 060");
    expect(h.runAction).toHaveBeenCalledTimes(1);
    expect(db.automationWait.create).not.toHaveBeenCalled();
    expect(result.steps[2]).toMatchObject({ action: "notify", status: "skipped", detail: "Not reached: an earlier action failed." });
  });

  it("holds nothing in a dry run, which reports every step", async () => {
    const result = await runRule(rule({ dryRun: true }), ctx({ dryRun: true }));

    expect(result.steps.map((step) => step.status)).toEqual(["would", "would", "would"]);
    expect(db.automationWait.create).not.toHaveBeenCalled();
    expect(db.automationRun.update).not.toHaveBeenCalled();
  });
});

describe("resumeHeld", () => {
  const held = {
    runId: "run_0",
    subjectType: "Lead" as const,
    subjectId: "lead_9",
    actions: [NOTIFY],
    fromIndex: 2,
    hop: 1,
    parentRunId: "run_parent",
    createdAt: new Date("2026-03-04T09:30:00.000Z"),
  };

  it("runs the held actions at their own positions, keeping the chain's hop", async () => {
    const result = await resumeHeld({ id: "rule_1", enabled: true, dryRun: false }, held, NOW);

    expect(result.status).toBe("ok");
    expect(h.runAction).toHaveBeenCalledTimes(1);
    expect(h.runAction.mock.calls[0][1]).toMatchObject({ hop: 1, parentRunId: "run_parent", subjectId: "lead_9", runId: "run_1" });
    expect(result.steps.map((step) => [step.index, step.action, step.status])).toEqual([
      [1, "wait", "done"],
      [2, "notify", "done"],
    ]);
    expect(result.steps[0].detail).toContain("run_0");
  });

  it("drops the held actions of a rule switched off meanwhile, and says so", async () => {
    const result = await resumeHeld({ id: "rule_1", enabled: false, dryRun: false }, held, NOW);

    expect(result.status).toBe("skipped");
    expect(result.error).toContain("switched off");
    expect(h.runAction).not.toHaveBeenCalled();
    expect(db.automationRun.create).toHaveBeenCalledTimes(1);
  });
});

describe("sweepAutomationWaits", () => {
  const row = (id: string) => ({
    id,
    ruleId: "rule_1",
    runId: "run_0",
    subjectType: "Lead",
    subjectId: "lead_9",
    actions: [NOTIFY],
    fromIndex: 2,
    hop: 0,
    parentRunId: null,
    resumeAt: NOW,
    createdAt: NOW,
    rule: { id: "rule_1", enabled: true, dryRun: false },
  });

  it("resumes due rows once each, skipping a row another sweep claimed", async () => {
    db.automationWait.findMany.mockResolvedValue([row("w1"), row("w2")]);
    db.automationWait.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    await expect(sweepAutomationWaits(NOW)).resolves.toEqual({ resumed: 1, failed: 0 });
    expect(db.automationWait.findMany.mock.calls[0][0].where).toEqual({ resumeAt: { lte: NOW } });
    expect(h.runAction).toHaveBeenCalledTimes(1);
  });

  it("keeps every held row while the kill switch is on", async () => {
    h.killed.mockResolvedValue(true);
    await expect(sweepAutomationWaits(NOW)).resolves.toEqual({ resumed: 0, failed: 0 });
    expect(db.automationWait.findMany).not.toHaveBeenCalled();
    expect(db.automationWait.deleteMany).not.toHaveBeenCalled();
  });

  it("does nothing before the migration", async () => {
    h.tableReady.mockResolvedValue(false);
    await expect(sweepAutomationWaits(NOW)).resolves.toEqual({ resumed: 0, failed: 0 });
    expect(db.automationWait.findMany).not.toHaveBeenCalled();
  });
});

describe("sweepConditionRules", () => {
  const conditionRule = {
    id: "rule_c",
    name: "Hot lead",
    trigger: { kind: "condition", subject: "Lead" },
    conditions: { all: [{ field: "stage", op: "eq", value: "hot" }] },
    actions: [NOTIFY],
    enabled: true,
    dryRun: false,
    hourlyCeiling: 100,
  };

  beforeEach(() => {
    db.automationRule.findMany.mockResolvedValue([conditionRule]);
    // The rule has answers on file; the first-sweep test says otherwise.
    db.automationConditionState.findFirst.mockResolvedValue({ subjectId: "older" });
  });

  it("only records answers on a rule's first sweep, so it fires on no record already true", async () => {
    db.automationConditionState.findMany.mockResolvedValue([]);
    db.automationConditionState.findFirst.mockResolvedValue(null);
    db.lead.findMany.mockResolvedValue([
      { id: "l1", stage: "hot" },
      { id: "l2", stage: "cold" },
    ]);

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 1, fired: 0, failed: 0 });
    expect(h.runAction).not.toHaveBeenCalled();
    expect(db.automationConditionState.createMany.mock.calls[0][0].data).toEqual([
      { ruleId: "rule_c", subjectId: "l1", matched: true, changedAt: NOW },
      { ruleId: "rule_c", subjectId: "l2", matched: false, changedAt: NOW },
    ]);
  });

  it("fires on false -> true and on a new record that arrives true, never on true -> true", async () => {
    db.automationConditionState.findMany.mockResolvedValue([
      { subjectId: "l1", matched: true },
      { subjectId: "l2", matched: false },
    ]);
    db.lead.findMany.mockResolvedValue([
      { id: "l1", stage: "hot" },
      { id: "l2", stage: "hot" },
      { id: "l3", stage: "hot" },
    ]);

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 1, fired: 2, failed: 0 });
    expect(h.runAction.mock.calls.map((call) => call[1].subjectId)).toEqual(["l2", "l3"]);
    expect(db.automationConditionState.upsert.mock.calls.map((call) => call[0].create.subjectId)).toEqual(["l2", "l3"]);
    // Only this batch's answers are read, never the rule's whole history.
    expect(db.automationConditionState.findMany.mock.calls[0][0].where).toEqual({
      ruleId: "rule_c",
      subjectId: { in: ["l1", "l2", "l3"] },
    });
  });

  it("is not a first sweep just because this batch is all new records", async () => {
    db.automationConditionState.findMany.mockResolvedValue([]);
    db.lead.findMany.mockResolvedValue([{ id: "l9", stage: "hot" }]);

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 1, fired: 1, failed: 0 });
    expect(h.runAction.mock.calls.map((call) => call[1].subjectId)).toEqual(["l9"]);
  });

  it("records true -> false, so the next match fires again", async () => {
    db.automationConditionState.findMany.mockResolvedValue([{ subjectId: "l1", matched: true }]);
    db.lead.findMany.mockResolvedValue([{ id: "l1", stage: "cold" }]);

    await sweepConditionRules(NOW);

    expect(h.runAction).not.toHaveBeenCalled();
    expect(db.automationConditionState.updateMany).toHaveBeenCalledWith({
      where: { ruleId: "rule_c", subjectId: "l1" },
      data: { matched: false, changedAt: NOW },
    });
  });

  it("spends the edge once an action ran, even a failed one, so a half-done run is not repeated", async () => {
    db.automationConditionState.findMany.mockResolvedValue([{ subjectId: "l1", matched: false }]);
    db.lead.findMany.mockResolvedValue([{ id: "l1", stage: "hot" }]);
    h.runAction.mockResolvedValueOnce({ index: 0, action: "notify", status: "failed", error: "nobody on duty" });

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 1, fired: 0, failed: 1 });
    expect(db.automationConditionState.upsert.mock.calls[0][0].update).toEqual({ matched: true, changedAt: NOW });
  });

  it("leaves the record at false when the run stopped before acting, so the next sweep tries again", async () => {
    db.automationConditionState.findMany.mockResolvedValue([{ subjectId: "l1", matched: false }]);
    db.lead.findMany.mockResolvedValue([{ id: "l1", stage: "hot" }]);
    // Off when the sweep starts, on by the time the run asks: a `killed` run, no steps.
    h.killed.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 1, fired: 0, failed: 1 });
    expect(h.runAction).not.toHaveBeenCalled();
    expect(db.automationConditionState.upsert).not.toHaveBeenCalled();
  });

  it("leaves a rule another sweep claimed in the last few minutes alone", async () => {
    db.automationRule.updateMany.mockResolvedValue({ count: 0 });

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 0, fired: 0, failed: 0 });
    expect(db.lead.findMany).not.toHaveBeenCalled();
  });

  it("ignores schedule and event rules", async () => {
    db.automationRule.findMany.mockResolvedValue([
      { ...conditionRule, id: "rule_s", trigger: { kind: "schedule", everyMinutes: 60, subject: "Lead" } },
      { ...conditionRule, id: "rule_e", trigger: { kind: "event", event: "lead.created" } },
    ]);

    await expect(sweepConditionRules(NOW)).resolves.toEqual({ rules: 0, fired: 0, failed: 0 });
    expect(db.automationRule.updateMany).not.toHaveBeenCalled();
  });
});

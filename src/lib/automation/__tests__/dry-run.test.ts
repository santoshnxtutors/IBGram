import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Action, ParsedRule, RunContext, RunStep } from "../types";

vi.mock("server-only", () => ({}));

/**
 * Dry run, and the run log.
 *
 * SCOPE, stated because it was once wrong: this file mocks `../actions`, so it
 * tests `runRule`'s ORCHESTRATION — which status each outcome produces, that a
 * run row is written every time — against a hand-written stand-in whose first
 * line is `if (ctx.dryRun)`. That stand-in is dry-run-safe by construction, so
 * nothing here can prove the real executor is. It passed while `run.ts` was
 * reaching `tripCeiling` on a dry run and writing to the database.
 *
 * `dry-run-real.test.ts` is the one that proves the gate, by running the real
 * `runAction` against a mocked database and asserting zero writes. Keep that
 * division in mind before adding a "dry run is safe" assertion here: it would
 * be testing the mock.
 *
 * Two promises are tested here, and the second is what makes the first worth
 * trusting:
 *
 *   1. A dry run takes no real action. The gate itself lives in `runAction`
 *      (see `actions.ts`, which owns one gate for all seven action types), so
 *      what the runner has to get right is narrower and tested here: it must
 *      tell the executor the truth about `dryRun`, and it must make no write
 *      of its own. The fake executor below honours the real contract — gated
 *      on `ctx.dryRun`, never throwing, returning a whole `RunStep` — so a
 *      runner that lied about either would fail these assertions.
 *   2. Every outcome writes a run row, skipped and killed included. Those are
 *      the two cases a cautious implementation quietly returns early from, and
 *      they are exactly the ones an operator needs: without them "the rule
 *      never fired" and "the rule fired and matched nothing" look identical
 *      from the console, and they have different fixes.
 *
 * The safety rails are mocked; they have their own tests. What is asserted
 * about them here is the ORDER the runner consults them in, which shows up
 * only as "the later gate was never asked".
 */

const h = vi.hoisted(() => ({
  evaluate: vi.fn(() => true),
  exceedsHopLimit: vi.fn(() => false),
  withinCeiling: vi.fn(async () => ({ ok: true, used: 1 })),
  tripCeiling: vi.fn(async () => {}),
  automationKilled: vi.fn(async () => false),

  /**
   * A stand-in that keeps the two halves of the real executor's contract: it
   * decides "would" versus "done" from `ctx.dryRun`, and it returns a step
   * rather than throwing. `index: 0` is deliberate — the real one cannot know
   * its position either, and the runner is responsible for stamping it.
   */
  runAction: vi.fn(
    async (action: { type: string }, ctx: { dryRun: boolean }): Promise<RunStep> =>
      ctx.dryRun
        ? { index: 0, action: action.type as Action["type"], status: "would", detail: `would ${action.type}`, ms: 0 }
        : { index: 0, action: action.type as Action["type"], status: "done", detail: `did ${action.type}`, ms: 3 },
  ),

  createRun: vi.fn(async () => ({ id: "run_1" })),
  updateRun: vi.fn(async () => ({ id: "run_1" })),
  updateRule: vi.fn(async () => ({ count: 1 })),
}));

/**
 * Only the calls the runner is allowed to make. A live run opens its row
 * before the first action and closes it with an update, so its id exists while
 * it acts (a webhook forwards it as the parent of any event it causes).
 *
 * Deliberately not a complete Prisma fake: if the runner ever reaches for
 * another model the test fails with a TypeError rather than passing quietly,
 * which is the assertion "a dry run writes nothing" actually needs.
 */
vi.mock("@/lib/db", () => ({
  prisma: {
    automationRun: { create: h.createRun, update: h.updateRun },
    automationRule: { updateMany: h.updateRule },
  },
}));

vi.mock("../conditions", () => ({ evaluate: h.evaluate }));
vi.mock("../loop-guard", () => ({ exceedsHopLimit: h.exceedsHopLimit, nextHop: async () => 0 }));
vi.mock("../ceiling", () => ({ withinCeiling: h.withinCeiling, tripCeiling: h.tripCeiling }));
vi.mock("../kill-switch", () => ({ automationKilled: h.automationKilled }));
vi.mock("../actions", () => ({ runAction: h.runAction }));

const { runRule } = await import("../run");

const NOW = new Date("2026-03-04T10:00:00.000Z");

const ACTIONS: Action[] = [
  { type: "assign", strategy: "round-robin" },
  { type: "notify", title: "New lead assigned", priority: "normal" },
];

function rule(overrides: Partial<ParsedRule> = {}): ParsedRule {
  return {
    id: "rule_1",
    name: "Unanswered lead escalates",
    trigger: { kind: "event", event: "lead.created" },
    conditions: { all: [{ field: "stage", op: "eq", value: "new" }] },
    actions: ACTIONS,
    enabled: true,
    dryRun: true,
    hourlyCeiling: 100,
    ...overrides,
  };
}

function ctx(overrides: Partial<RunContext> = {}): RunContext {
  return {
    ruleId: "rule_1",
    subjectType: "Lead",
    subjectId: "lead_9",
    subject: { stage: "new" },
    dryRun: true,
    hop: 0,
    parentRunId: null,
    now: NOW,
    ...overrides,
  };
}

/**
 * The run row as stored: the single `automationRun.create`, with the update
 * that closed it applied on top (live runs open early; dry runs write once).
 */
function runRow(): Record<string, unknown> {
  expect(h.createRun).toHaveBeenCalledTimes(1);
  const closed = h.updateRun.mock.calls.at(-1)?.[0].data ?? {};
  return { ...h.createRun.mock.calls[0][0].data, ...closed };
}

function storedSteps(): RunStep[] {
  return runRow().steps as RunStep[];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runRule, dry run", () => {
  it("writes a run row marked dryRun with every step 'would'", async () => {
    const result = await runRule(rule(), ctx());

    expect(result.status).toBe("ok");
    expect(result.steps.map((step) => step.status)).toEqual(["would", "would"]);
    expect(result.steps.map((step) => step.action)).toEqual(["assign", "notify"]);
    expect(result.runId).toBe("run_1");

    const row = runRow();
    expect(row.dryRun).toBe(true);
    expect(row.status).toBe("ok");
    expect(row.ruleId).toBe("rule_1");
    expect(row.subjectType).toBe("Lead");
    expect(row.subjectId).toBe("lead_9");
    expect(row.hop).toBe(0);
    expect(row.parentRunId).toBeNull();
    // The pinned clock is what the run was evaluated against, so it is what
    // `startedAt` has to record; `finishedAt` is real wall time, and the pair
    // is what makes a slow rule visible in the log.
    expect(row.startedAt).toEqual(NOW);
    expect(row.finishedAt).toBeInstanceOf(Date);

    expect(storedSteps().map((step) => step.status)).toEqual(["would", "would"]);
  });

  it("tells the executor it is a dry run", async () => {
    await runRule(rule(), ctx());

    // The runner passing `dryRun: false` into a dry run is the one bug that
    // would make every other dry-run guarantee in this file worthless.
    expect(h.runAction).toHaveBeenCalledTimes(2);
    for (const [, passed] of h.runAction.mock.calls) {
      expect(passed.dryRun).toBe(true);
    }
  });

  it("makes no write but the run row", async () => {
    await runRule(rule(), ctx());

    // No runCount bump, no lastRunAt: a dry run must leave the rule itself
    // untouched, or a fortnight of dry-running reads in the console exactly
    // like a fortnight of live traffic.
    expect(h.updateRule).not.toHaveBeenCalled();
    expect(h.createRun).toHaveBeenCalledTimes(1);
  });
});

describe("runRule, live", () => {
  it("runs the actions in order, keeps their trace, and bumps runCount", async () => {
    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("ok");
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done"]);
    expect(h.runAction.mock.calls.map((call) => call[0].type)).toEqual(["assign", "notify"]);

    // The executor returns every step as index 0 because it cannot see the
    // list; the runner stamps the real position, and the trace is unreadable
    // if it does not.
    expect(storedSteps().map((step) => step.index)).toEqual([0, 1]);
    expect(storedSteps().map((step) => step.detail)).toEqual(["did assign", "did notify"]);
    expect(runRow().dryRun).toBe(false);

    const bump = h.updateRule.mock.calls[0][0];
    expect(bump.where).toEqual({ id: "rule_1" });
    expect(bump.data.runCount).toEqual({ increment: 1 });
    expect(bump.data.lastRunAt).toEqual(NOW);
    expect(bump.data.lastError).toBeNull();
  });

  it("stops at a failed action, marks the rest unreached, and stores lastError", async () => {
    h.runAction.mockResolvedValueOnce({
      index: 0,
      action: "assign",
      status: "failed",
      error: "Nobody to assign to: every lead is off duty.",
    });

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("failed");
    expect(result.steps.map((step) => step.status)).toEqual(["failed", "skipped"]);
    expect(result.error).toBe("Nobody to assign to: every lead is off duty.");
    // The notify must not have run against a lead that was never assigned.
    expect(h.runAction).toHaveBeenCalledTimes(1);
    expect(storedSteps()[1].index).toBe(1);

    const bump = h.updateRule.mock.calls[0][0];
    expect(bump.data.lastError).toBe("Nobody to assign to: every lead is off duty.");
    expect(bump.data.runCount).toBeUndefined();
  });

  it("does not treat a skipped action as a failure", async () => {
    // `wait` and an already-assigned subject both come back skipped. A rule
    // that did nothing because there was nothing to do has not failed, and
    // marking it failed would have operators chasing healthy rules.
    h.runAction.mockResolvedValueOnce({ index: 0, action: "assign", status: "skipped", detail: "already theirs" });

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("ok");
    expect(result.steps.map((step) => step.status)).toEqual(["skipped", "done"]);
    expect(h.updateRule.mock.calls[0][0].data.runCount).toEqual({ increment: 1 });
  });
});

describe("runRule, outcomes that did nothing", () => {
  it("still writes a run row when the conditions do not match", async () => {
    h.evaluate.mockReturnValueOnce(false);

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("skipped");
    expect(result.steps).toEqual([]);
    expect(result.runId).toBe("run_1");
    expect(runRow().status).toBe("skipped");

    expect(h.runAction).not.toHaveBeenCalled();
    expect(h.updateRule).not.toHaveBeenCalled();
  });

  it("writes a 'killed' row and asks nothing else when the switch is on", async () => {
    h.automationKilled.mockResolvedValueOnce(true);

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("killed");
    expect(result.steps).toEqual([]);
    expect(runRow().status).toBe("killed");
    expect(runRow().error).toContain("kill switch");

    expect(h.runAction).not.toHaveBeenCalled();
    // The ordering claim in run.ts. The switch is absolute, so nothing after
    // it is consulted — a ceiling checked here could auto-disable rules during
    // a deliberate halt, and somebody has to re-enable them all afterwards.
    expect(h.exceedsHopLimit).not.toHaveBeenCalled();
    expect(h.withinCeiling).not.toHaveBeenCalled();
    expect(h.tripCeiling).not.toHaveBeenCalled();
    expect(h.evaluate).not.toHaveBeenCalled();
  });

  it("writes a 'looped' row before the ceiling can disable an innocent rule", async () => {
    h.exceedsHopLimit.mockReturnValueOnce(true);

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false, hop: 3 }));

    expect(result.status).toBe("looped");
    expect(runRow().hop).toBe(3);
    // The fault belongs to the chain, not to this rule, so this rule must not
    // be the one that gets switched off for it.
    expect(h.tripCeiling).not.toHaveBeenCalled();
    expect(h.runAction).not.toHaveBeenCalled();
  });

  it("trips the ceiling and writes a 'ceiling' row", async () => {
    h.withinCeiling.mockResolvedValueOnce({ ok: false, used: 100 });

    const result = await runRule(rule({ dryRun: false }), ctx({ dryRun: false }));

    expect(result.status).toBe("ceiling");
    // The count travels with the trip. A second count inside `tripCeiling`
    // would read a different number than the one that crossed the line.
    expect(h.tripCeiling).toHaveBeenCalledWith("rule_1", 100, NOW);
    expect(runRow().status).toBe("ceiling");
    expect(h.evaluate).not.toHaveBeenCalled();
    expect(h.runAction).not.toHaveBeenCalled();
  });
});

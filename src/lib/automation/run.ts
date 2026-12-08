/**
 * The executor: the one place a rule actually runs.
 *
 * The safety rails live in their own modules — the kill switch, the hop guard,
 * the hourly ceiling — and this file is what decides the ORDER they are asked
 * in, which is the part that has to be right. It also guarantees the thing the
 * spec cares most about: every outcome writes an `AutomationRun` row, including
 * the boring ones. A rule that silently did nothing is the hardest automation
 * bug there is, because the operator cannot tell "it never fired" from "it
 * fired and the conditions did not match" from "the kill switch ate it", and
 * those three have three different fixes. The run log is the only place that
 * distinction exists.
 */

import "server-only";

import { Prisma } from "@prisma/client";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import { runAction } from "./actions";
import { tripCeiling, withinCeiling } from "./ceiling";
import { evaluate } from "./conditions";
import { automationKilled } from "./kill-switch";
import { exceedsHopLimit, nextHop } from "./loop-guard";
import {
  parseRule,
  type Action,
  type ParsedRule,
  type RunContext,
  type RunResult,
  type RunStatus,
  type RunStep,
  type SubjectType,
} from "./types";

/**
 * Write the run row and shape the result.
 *
 * Takes `error` as a plain string rather than reading it off `steps` so a
 * run that failed before any step existed — looped, ceiling — can still say
 * why in the column an operator filters on.
 */
async function record(
  ctx: RunContext,
  status: RunStatus,
  steps: RunStep[],
  error?: string,
): Promise<RunResult> {
  const result: RunResult = { runId: ctx.runId ?? null, status, steps, ...(error ? { error } : {}) };

  try {
    if (ctx.runId) {
      // Opened before the actions (see `openRun`); this closes it. `error` is
      // written even when empty, to clear the "did not finish" it opened with.
      await prisma.automationRun.update({
        where: { id: ctx.runId },
        data: {
          status,
          steps: steps as unknown as Prisma.InputJsonValue,
          error: error ?? null,
          finishedAt: new Date(),
        },
      });
      return result;
    }

    const row = await prisma.automationRun.create({
      data: {
        ruleId: ctx.ruleId,
        subjectType: ctx.subjectType,
        subjectId: ctx.subjectId,
        status,
        // Prisma's Json input type rejects an array of typed objects whose
        // properties are optional, because `undefined` is not valid Json even
        // though the serialiser drops it.
        steps: steps as unknown as Prisma.InputJsonValue,
        error,
        dryRun: ctx.dryRun,
        hop: ctx.hop,
        parentRunId: ctx.parentRunId,
        // `startedAt` is the pinned clock the whole run was evaluated against;
        // `finishedAt` is real wall time, so the two together measure the run.
        startedAt: ctx.now,
        finishedAt: new Date(),
      },
      select: { id: true },
    });
    result.runId = row.id;
  } catch (cause) {
    // The run already happened, logged or not, so the caller gets its result
    // either way — that is what `runId: null` is for in the contract. Letting
    // this throw would be worse: it would report a rule as having failed when
    // its actions all succeeded, and a retry would then run them twice.
    console.error(
      `[automation] rule ${ctx.ruleId} ran (${status}) but its run row could not be written:`,
      cause,
    );
  }

  return result;
}

/** What a run row says while its actions are still running. */
const UNFINISHED = "The run did not finish: the process stopped while its actions were running.";

/**
 * Open the run row before the first action, so the run has an id while it acts.
 *
 * Two things need it. A webhook sends it as `X-Automation-Parent`, and a
 * receiver that turns the call into a new event passes it on as that event's
 * parent; `nextHop` can only count a chain whose rows exist, so the row must be
 * there before the webhook fires, not after it. And a `wait` names the run it
 * holds actions for.
 *
 * It opens as `failed` with no `finishedAt`, which is the truth if the process
 * dies mid-run: before this, a crash between two actions left no row at all.
 * `record` overwrites both when the run ends. Live runs only: a dry run takes
 * no action that could need the id.
 */
async function openRun(ctx: RunContext): Promise<string | null> {
  try {
    const row = await prisma.automationRun.create({
      data: {
        ruleId: ctx.ruleId,
        subjectType: ctx.subjectType,
        subjectId: ctx.subjectId,
        status: "failed",
        error: UNFINISHED,
        dryRun: ctx.dryRun,
        hop: ctx.hop,
        parentRunId: ctx.parentRunId,
        startedAt: ctx.now,
      },
      select: { id: true },
    });
    return row.id;
  } catch (cause) {
    // Not fatal: `record` then creates the row at the end, as it always did.
    console.error(`[automation] rule ${ctx.ruleId}: could not open its run row:`, cause);
    return null;
  }
}

/**
 * Hold the actions after a `wait` until they are due.
 *
 * Snapshotted into `AutomationWait` rather than re-read from the rule later,
 * so editing the rule cannot change what a started run does next.
 * `sweepAutomationWaits` resumes the row. Before migration 060 there is no
 * table to hold them in, and running them at once is the bug this replaced,
 * so the step fails and says so.
 */
async function holdRemaining(rest: Action[], fromIndex: number, resumeAt: Date, ctx: RunContext): Promise<RunStep> {
  const startedAt = Date.now();
  if (!(await tableReady("AutomationWait"))) {
    return {
      index: 0,
      action: "wait",
      status: "failed",
      error:
        "A wait needs the AutomationWait table (migration 060-c-automation), which is not applied yet, so the actions after it were not run.",
      ms: Date.now() - startedAt,
    };
  }

  await prisma.automationWait.create({
    data: {
      ruleId: ctx.ruleId,
      runId: ctx.runId ?? null,
      subjectType: ctx.subjectType,
      subjectId: ctx.subjectId,
      actions: rest as unknown as Prisma.InputJsonValue,
      fromIndex,
      hop: ctx.hop,
      parentRunId: ctx.parentRunId,
      resumeAt,
    },
    select: { id: true },
  });

  return {
    index: 0,
    action: "wait",
    status: "done",
    detail: `holding ${rest.length} action(s) until ${resumeAt.toISOString()}`,
    ms: Date.now() - startedAt,
  };
}

/**
 * Run `actions` in order, appending to `steps`. `offset` is the rule position
 * of the first one, so a resumed run's trace lines up with the rule.
 *
 * A failed step stops the sequence. A live `wait` with actions after it stops
 * it too, having handed those actions to `holdRemaining`.
 */
async function runActions(
  actions: Action[],
  offset: number,
  ctx: RunContext,
  steps: RunStep[],
): Promise<{ status: RunStatus; error?: string }> {
  const skipRest = (from: number, detail: string): void => {
    for (let rest = from; rest < actions.length; rest += 1) {
      steps.push({ index: offset + rest, action: actions[rest].type, status: "skipped", detail });
    }
  };

  for (let at = 0; at < actions.length; at += 1) {
    const action = actions[at];
    const index = offset + at;

    if (action.type === "wait" && !ctx.dryRun && at < actions.length - 1) {
      const resumeAt = new Date(ctx.now.getTime() + action.minutes * 60_000);
      const held = await holdRemaining(actions.slice(at + 1), index + 1, resumeAt, ctx);
      steps.push({ ...held, index });
      if (held.status === "failed") {
        skipRest(at + 1, "Not reached: an earlier action failed.");
        return { status: "failed", error: held.error };
      }
      skipRest(at + 1, `Held by the wait; runs after ${resumeAt.toISOString()}.`);
      return { status: "ok" };
    }

    // There is no `if (ctx.dryRun)` here on purpose. `runAction` gates on it
    // itself, in the module that knows what each action type would have done;
    // a second gate here would mean two places to forget one. It is also
    // documented never to throw — a webhook timeout or a Prisma error comes
    // back as a `failed` step — so a try/catch would be dead code that hides
    // which side of the boundary a real bug is on.
    const step = await runAction(action, ctx);

    // The executor cannot know where it sits in the list, so the position is
    // stamped here. Without it every step in the trace reads as index 0 and
    // the order an operator is trying to follow is lost.
    steps.push({ ...step, index });

    if (step.status !== "failed") continue;

    // Stop the sequence, and name every action that was not reached. A rule's
    // actions are ordered and usually dependent — "assign, then notify the
    // assignee" — so carrying on past a failure acts on a half-applied state.
    // The unreached ones are written as `skipped` rather than omitted, because
    // a trace that simply ends looks identical to a rule somebody shortened
    // afterwards.
    skipRest(at + 1, "Not reached: an earlier action failed.");
    return { status: "failed", error: step.error ?? `The ${step.action} action failed without saying why.` };
  }

  return { status: "ok" };
}

/**
 * Run one rule against one subject.
 *
 * The order of the four checks below is deliberate, and it is "most absolute
 * and cheapest first":
 *
 *   1. The kill switch outranks everything. It is the operator's stop button,
 *      and a stop button that still evaluates conditions against live rows —
 *      or worse, trips a ceiling and auto-disables rules — is not a stop
 *      button. It is also one setting read, so it costs nothing to put first.
 *   2. The hop limit next. A run already three deep in a chain is evidence of
 *      a loop; whether it is also over its ceiling is a detail, and tripping
 *      the ceiling would disable a rule for a fault that is the CHAIN's, not
 *      that rule's.
 *   3. The ceiling before the conditions, because a runaway rule firing
 *      thousands of times an hour must stop hammering the condition evaluator
 *      (which reads the subject's related rows) and not merely stop acting.
 *   4. The conditions before the actions, obviously — but note this is the
 *      last gate, so a rule that matches nothing still costs a ceiling slot.
 *      That is intended: the ceiling is a rate limit on a rule, and a rule
 *      evaluating a million rows an hour is a problem even if it acts on none.
 */
export async function runRule(rule: ParsedRule, ctx: RunContext): Promise<RunResult> {
  const steps: RunStep[] = [];
  // A copy, because the run's own id is written onto it once its row opens,
  // and the caller's context must not come back carrying it.
  const run: RunContext = { ...ctx, runId: null };

  /**
   * The promise above — "every outcome writes an AutomationRun row" — was not
   * actually kept, and it failed in the places that mattered most.
   *
   * Three awaits below can throw before any `record()` is reached:
   * `withinCeiling` (a count), `tripCeiling` (which deliberately lets a failed
   * disable propagate), and the `updateMany` that bumps `runCount` — and that
   * last one runs AFTER every action has executed. A throw there meant the
   * writes, emails and webhook POSTs had all happened with no run row at all,
   * which is precisely the untraceable outcome the run log exists to prevent.
   *
   * Worse, an escaping throw also aborted `fireEvent`'s loop, so one bad rule
   * stopped every other rule from answering the same event.
   *
   * So the whole body is wrapped. Anything unhandled becomes a recorded
   * `failed` run carrying the error, and the caller gets a result instead of
   * an exception.
   */
  try {
    return await runRuleInner(rule, run, steps);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return record(run, "failed", steps, `The run itself failed: ${message}`);
  }
}

async function runRuleInner(
  rule: ParsedRule,
  ctx: RunContext,
  steps: RunStep[],
): Promise<RunResult> {

  if (await automationKilled()) {
    // A suppressed run is still recorded. "What did the switch stop?" is the
    // first question asked the moment anyone flips it back on, and without
    // these rows the only answer is a shrug.
    return record(ctx, "killed", steps, "The global automation kill switch is on.");
  }

  if (exceedsHopLimit(ctx.hop)) {
    return record(
      ctx,
      "looped",
      steps,
      `Stopped at hop ${ctx.hop}: an action in this chain re-triggered the chain.`,
    );
  }

  const ceiling = await withinCeiling(rule.id, rule.hourlyCeiling, ctx.now, ctx.dryRun);
  if (!ceiling.ok) {
    /**
     * A dry run reports the ceiling; it does not trip it.
     *
     * `tripCeiling` disables the rule and raises an URGENT notification to the
     * oversight group — both real writes. Reaching it from a dry run broke the
     * one promise dry-run exists to make, and broke it in the worst possible
     * place: the seven starter rules all ship with `dryRun: true` precisely so
     * the plan's dry-run week produces evidence without consequences, and a
     * rule evaluating a large sweep would have disabled itself and paged
     * people during exactly that week.
     *
     * The run row is still written, so the trace shows the ceiling WOULD have
     * tripped — which is the information a dry run is for.
     */
    if (!ctx.dryRun) {
      // Trip first, record second: if the log write fails the rule must still
      // be off, because the point of the ceiling is that it stops the bleeding
      // without waiting for a human.
      await tripCeiling(rule.id, ceiling.used, ctx.now);
    }
    return record(
      ctx,
      "ceiling",
      steps,
      ctx.dryRun
        ? `Hourly ceiling of ${rule.hourlyCeiling} would have been crossed at ${ceiling.used} runs. Dry run: the rule was NOT disabled.`
        : `Hourly ceiling of ${rule.hourlyCeiling} crossed at ${ceiling.used} runs; the rule has been disabled.`,
    );
  }

  if (!evaluate(rule.conditions, ctx.subject, ctx.now)) {
    return record(ctx, "skipped", steps);
  }

  if (!ctx.dryRun) ctx.runId = await openRun(ctx);

  const { status, error } = await runActions(rule.actions, 0, ctx, steps);

  if (!ctx.dryRun) {
    // `updateMany`, not `update`: a rule deleted while its own run was in
    // flight would make `update` throw P2025 and turn a completed run into a
    // failure. A zero-row update here is the correct outcome, not an error.
    await prisma.automationRule.updateMany({
      where: { id: rule.id },
      data:
        status === "failed"
          ? { lastRunAt: ctx.now, lastError: error }
          : {
              runCount: { increment: 1 },
              lastRunAt: ctx.now,
              // Cleared on success deliberately. An error from last week left
              // sitting beside a rule that has worked ever since is a week of
              // somebody chasing a fault that already healed.
              lastError: null,
            },
    });
  }

  return record(ctx, status, steps, error);
}

/**
 * Dispatch one event to every rule listening for it.
 *
 * `parentRunId` is how a chain stays honest: an action that re-fires an event
 * passes the run it came from, and the depth is counted from that chain by
 * `nextHop` rather than incremented by the caller. A caller that forgets to
 * increment produces exactly the loop the guard exists to catch, and the guard
 * would never see it.
 */
export async function fireEvent(
  event: string,
  subjectType: SubjectType,
  subjectId: string,
  subject: Record<string, unknown>,
  parentRunId: string | null = null,
): Promise<RunResult[]> {
  const rows = await prisma.automationRule.findMany({
    // Every enabled rule, then matched in memory. A Postgres Json-path filter
    // on `trigger` would be a second implementation of `parseTrigger` that can
    // disagree with the real one, and this table holds tens of rows. Add the
    // path filter if it ever reaches hundreds.
    where: { enabled: true },
    select: {
      id: true,
      name: true,
      trigger: true,
      conditions: true,
      actions: true,
      enabled: true,
      dryRun: true,
      hourlyCeiling: true,
    },
    orderBy: { createdAt: "asc" },
  });

  // One clock for the whole dispatch, so two rules reacting to the same event
  // cannot disagree about whether a lead is "older than 120 minutes".
  const now = new Date();
  const hop = await nextHop(parentRunId);
  const results: RunResult[] = [];

  // One rule at a time, oldest first, and NOT `Promise.all`. Two rules firing
  // on the same event routinely touch the same record — one assigns the lead,
  // the next notifies its owner — and in parallel the second reads an owner the
  // first has not written yet. Rules are also the slowest thing here only when
  // one calls a webhook, and that is the case where serialising is right
  // anyway, because it is also the one that can be retried.
  for (const row of rows) {
    const rule = parseRule(row);

    if (!rule) {
      // Logged and stepped over, never thrown: one row hand-edited in psql or
      // half-written by a crashed save must not stop the other six rules from
      // answering this event.
      console.error(
        `[automation] rule ${row.id} ("${row.name}") has an unreadable trigger, conditions or actions; skipped.`,
      );
      continue;
    }

    if (rule.trigger.kind !== "event" || rule.trigger.event !== event) continue;

    results.push(
      await runRule(rule, {
        ruleId: rule.id,
        subjectType,
        subjectId,
        subject,
        dryRun: rule.dryRun,
        hop,
        parentRunId,
        now,
      }),
    );
  }

  return results;
}

/**
 * Run the actions a `wait` held, now that they are due.
 *
 * A continuation of a run that already matched, so it neither asks the
 * conditions again nor spends a ceiling slot: the wait delayed those actions,
 * it did not make a new decision. It keeps the original hop and parent, so a
 * chain that waits is no shallower for it. It writes its own run row, whose
 * first step is the wait it resumed from.
 *
 * A rule switched off while the run waited does not act: the row records the
 * drop. A rule switched to dry run since then reports what it would have done.
 */
export async function resumeHeld(
  rule: { id: string; enabled: boolean; dryRun: boolean },
  held: {
    runId: string | null;
    subjectType: SubjectType | null;
    subjectId: string | null;
    actions: Action[] | null;
    fromIndex: number;
    hop: number;
    parentRunId: string | null;
    createdAt: Date;
  },
  now: Date,
): Promise<RunResult> {
  const run: RunContext = {
    ruleId: rule.id,
    subjectType: held.subjectType,
    subjectId: held.subjectId,
    subject: {},
    dryRun: rule.dryRun,
    hop: held.hop,
    parentRunId: held.parentRunId,
    now,
    runId: null,
  };
  const steps: RunStep[] = [
    {
      index: Math.max(0, held.fromIndex - 1),
      action: "wait",
      status: "done",
      detail: `resumed ${held.runId ? `run ${held.runId}` : "a run"}, held since ${held.createdAt.toISOString()}`,
    },
  ];

  if (!rule.enabled) {
    return record(run, "skipped", steps, "The rule was switched off while this run waited, so the held actions were dropped.");
  }
  if (!held.actions) {
    return record(run, "failed", steps, "The held actions could not be read, so none of them ran.");
  }

  try {
    if (!run.dryRun) run.runId = await openRun(run);
    const { status, error } = await runActions(held.actions, held.fromIndex, run, steps);
    if (!run.dryRun && status === "failed") {
      await prisma.automationRule.updateMany({ where: { id: rule.id }, data: { lastRunAt: now, lastError: error } });
    }
    return record(run, status, steps, error);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return record(run, "failed", steps, `The resumed run failed: ${message}`);
  }
}

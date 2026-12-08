import "server-only";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import { evaluate } from "./conditions";
import { automationKilled } from "./kill-switch";
import { resumeHeld, runRule } from "./run";
import { isSubjectType, parseActions, parseRule, type SubjectType } from "./types";

/**
 * The two automation sweeps the tick runs besides schedule rules.
 *
 *   - `sweepAutomationWaits` resumes the actions a `wait` step held.
 *   - `sweepConditionRules` fires condition-trigger rules on the record's
 *     false -> true edge, never while it simply stays true.
 *
 * Both are safe every five minutes and from overlapping ticks: a wait row is
 * deleted as it is claimed, and a condition rule is claimed through its
 * `lastRunAt` the way the tick claims a schedule rule. Neither throws for one
 * bad row. Both do nothing while the kill switch is on, and the held waits are
 * kept, not dropped, so they resume once it is off.
 */

/** Waits resumed per sweep; the rest are due next time, oldest first. */
const WAITS_PER_SWEEP = 50;

/** Records one condition rule looks at per sweep: the newest, as the tick does. */
const SUBJECTS_PER_RULE = 200;

/** A condition rule is looked at once per this many minutes, whoever calls. */
const CONDITION_EVERY_MINUTES = 4;

/** Leave room in a five-minute tick for everything else it runs. */
const SWEEP_BUDGET_MS = 20_000;

export async function sweepAutomationWaits(now: Date): Promise<{ resumed: number; failed: number }> {
  const out = { resumed: 0, failed: 0 };
  if (!(await tableReady("AutomationWait"))) return out;
  if (await automationKilled()) return out;

  const due = await prisma.automationWait.findMany({
    where: { resumeAt: { lte: now } },
    orderBy: { resumeAt: "asc" },
    take: WAITS_PER_SWEEP,
    include: { rule: { select: { id: true, enabled: true, dryRun: true } } },
  });

  const deadline = Date.now() + SWEEP_BUDGET_MS;
  for (const wait of due) {
    if (Date.now() > deadline) break;
    try {
      // The delete is the claim: of two overlapping sweeps, one gets count 1.
      const { count } = await prisma.automationWait.deleteMany({ where: { id: wait.id } });
      if (count === 0) continue;

      const result = await resumeHeld(
        wait.rule,
        {
          runId: wait.runId,
          subjectType: isSubjectType(wait.subjectType) ? wait.subjectType : null,
          subjectId: wait.subjectId,
          actions: parseActions(wait.actions),
          fromIndex: wait.fromIndex,
          hop: wait.hop,
          parentRunId: wait.parentRunId,
          createdAt: wait.createdAt,
        },
        now,
      );
      if (result.status === "failed") out.failed += 1;
      else out.resumed += 1;
    } catch (error) {
      out.failed += 1;
      console.error(`[automation] held run ${wait.id} could not be resumed:`, error);
    }
  }
  return out;
}

type SweepRows = {
  findMany(args: {
    take: number;
    orderBy: { createdAt: "desc" };
  }): Promise<Array<Record<string, unknown> & { id: string }>>;
};

function rowsFor(type: SubjectType): SweepRows {
  switch (type) {
    case "Lead":
      return prisma.lead as unknown as SweepRows;
    case "Tutor":
      return prisma.tutor as unknown as SweepRows;
    case "StudentProfile":
      return prisma.studentProfile as unknown as SweepRows;
    case "Payment":
      return prisma.payment as unknown as SweepRows;
    case "TuitionPackage":
      return prisma.tuitionPackage as unknown as SweepRows;
    case "DemoBooking":
      return prisma.demoBooking as unknown as SweepRows;
    case "WorkItem":
      return prisma.workItem as unknown as SweepRows;
  }
}

/**
 * Fire condition rules on the edge, not the level.
 *
 * `AutomationConditionState` keeps the last answer per (rule, record). A rule's
 * first sweep only records answers: firing then would act on every record that
 * was already true when the rule was written, which is a bulk action, not a
 * trigger. After that, a record the rule has not seen before counts as having
 * been false, so a new record that arrives true fires. A run stopped before
 * its first action (kill switch, ceiling) leaves the answer at false, so it is
 * tried again; one whose actions ran has spent the edge, even if one failed.
 *
 * ponytail: the newest 200 records per rule, like the tick. An older record
 * that turns true is not seen; page through by cursor if that ever matters.
 */
export async function sweepConditionRules(now: Date): Promise<{ rules: number; fired: number; failed: number }> {
  const out = { rules: 0, fired: 0, failed: 0 };
  if (!(await tableReady("AutomationConditionState"))) return out;
  if (await automationKilled()) return out;

  const rows = await prisma.automationRule.findMany({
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

  const deadline = Date.now() + SWEEP_BUDGET_MS;
  for (const row of rows) {
    if (Date.now() > deadline) break;
    const rule = parseRule(row);
    if (!rule || rule.trigger.kind !== "condition") continue;
    const subjectType = rule.trigger.subject;

    try {
      const claimed = await prisma.automationRule.updateMany({
        where: {
          id: rule.id,
          OR: [{ lastRunAt: null }, { lastRunAt: { lte: new Date(now.getTime() - CONDITION_EVERY_MINUTES * 60_000) } }],
        },
        data: { lastRunAt: now },
      });
      if (claimed.count === 0) continue;
      out.rules += 1;

      const subjects = await rowsFor(subjectType).findMany({ take: SUBJECTS_PER_RULE, orderBy: { createdAt: "desc" } });
      // This batch's answers, and whether the rule has any at all: the table
      // keeps a row for every record the rule has ever seen, so reading all of
      // it would cost more on every sweep, for ever.
      const [known, anyKnown] = await Promise.all([
        prisma.automationConditionState.findMany({
          where: { ruleId: rule.id, subjectId: { in: subjects.map((subject) => subject.id) } },
          select: { subjectId: true, matched: true },
        }),
        prisma.automationConditionState.findFirst({ where: { ruleId: rule.id }, select: { subjectId: true } }),
      ]);
      const before = new Map(known.map((state) => [state.subjectId, state.matched]));
      const firstSweep = anyKnown === null;

      const fresh: Array<{ ruleId: string; subjectId: string; matched: boolean; changedAt: Date }> = [];
      for (const subject of subjects) {
        const matched = evaluate(rule.conditions, subject, now);
        const was = before.get(subject.id);

        if (firstSweep) {
          fresh.push({ ruleId: rule.id, subjectId: subject.id, matched, changedAt: now });
          continue;
        }
        if (was === matched || (was === undefined && !matched)) {
          if (was === undefined) fresh.push({ ruleId: rule.id, subjectId: subject.id, matched, changedAt: now });
          continue;
        }

        if (!matched) {
          await prisma.automationConditionState.updateMany({
            where: { ruleId: rule.id, subjectId: subject.id },
            data: { matched: false, changedAt: now },
          });
          continue;
        }

        // false (or never seen) -> true: the edge this trigger is for.
        const result = await runRule(rule, {
          ruleId: rule.id,
          subjectType,
          subjectId: subject.id,
          subject,
          dryRun: rule.dryRun,
          hop: 0,
          parentRunId: null,
          now,
        });
        // The edge is spent once any action has run, even if a later one
        // failed: firing again would repeat the ones that worked (an email, a
        // job) every few minutes. Only a run stopped before its first action
        // (kill switch, ceiling, an error) leaves the answer false, to retry.
        if (result.steps.length === 0 && result.status !== "ok") {
          out.failed += 1;
          continue;
        }
        if (result.status === "failed") out.failed += 1;
        else out.fired += 1;
        await prisma.automationConditionState.upsert({
          where: { ruleId_subjectId: { ruleId: rule.id, subjectId: subject.id } },
          create: { ruleId: rule.id, subjectId: subject.id, matched: true, changedAt: now },
          update: { matched: true, changedAt: now },
        });
      }

      if (fresh.length > 0) {
        await prisma.automationConditionState.createMany({ data: fresh, skipDuplicates: true });
      }
    } catch (error) {
      out.failed += 1;
      console.error(`[automation] condition rule ${rule.id} ("${rule.name}") could not be swept:`, error);
    }
  }
  return out;
}

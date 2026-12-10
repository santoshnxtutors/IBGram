"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { tableReady } from "@/lib/admin/schema-ready";
import { setKillSwitch } from "@/lib/automation/kill-switch";
import { runRule } from "@/lib/automation/run";
import { seedStarterRules } from "@/lib/automation/starter-rules";
import {
  isCampaignTrigger,
  isSubjectType,
  parseActions,
  parseConditions,
  parseRule,
  parseTrigger,
  type Action,
  type ConditionNode,
  type RunStep,
  type SubjectType,
  type Trigger,
} from "@/lib/automation/types";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed, type StaffContext } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { inTerritory } from "./record-scope";
import { RULE_LIMITS, countLeaves, moneyFieldsIn } from "./rule-options";

/**
 * Writing, arming and rehearsing automation rules.
 *
 * Two rules govern everything in this file.
 *
 * The first: a rule that does not parse is REFUSED, never stored. The engine
 * narrows every Json column on the way back out and steps over a row it cannot
 * read — correctly, because one hand-edited row must not stop six working rules
 * from answering an event. The cost is that a malformed rule is invisible: it
 * sits in the table looking armed and silently never fires. So the validation
 * that matters happens here, at the only point where a human is present to be
 * told what is wrong with it.
 *
 * The second: going live is a decision, and rehearsing is not. Every write that
 * can cause an action in the world — leaving dry run, deleting a rule and its
 * trace, halting or resuming everything — goes through `requireConfirmed` and
 * carries a typed reason onto its audit row. Turning dry run back ON, or
 * disabling a rule, asks for nothing: the safe direction must never be the
 * slower one, or an operator reaches for it a minute too late.
 *
 * Nothing here throws. A thrown server action reaches the browser as an opaque
 * digest, so an operator who just armed a rule would not know whether it took.
 */

export type RuleActionResult = { ok: true; message: string } | { ok: false; error: string };

export type RuleTestResult =
  | {
      ok: true;
      status: string;
      steps: RunStep[];
      matched: boolean;
      error?: string;
      sentence: string;
    }
  | { ok: false; error: string };

const PATH = "/admin/rules";

function describe(caught: unknown): string {
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? `Write a reason of at least ${RULE_LIMITS.reasonMin} characters before confirming.`
      : "You do not have access to change automation.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (isMissingTableError(caught)) {
    return "Automation is not set up on this environment yet — the Phase 6 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

type Parsed = {
  name: string;
  hourlyCeiling: number;
  trigger: Trigger;
  conditions: ConditionNode;
  actions: Action[];
};

/**
 * Narrow a submitted draft, or say exactly which part of it is wrong.
 *
 * The three `parse*` guards are the same ones the engine applies on read, which
 * is the point: anything this function accepts is something `parseRule` will
 * accept afterwards, so a saved rule is a rule that runs. They return `null`
 * rather than a reason, so the messages here name the part rather than the
 * fault — enough for an operator to find it in the form, which is all they can
 * act on anyway.
 */
function parseDraft(input: {
  name?: unknown;
  hourlyCeiling?: unknown;
  trigger?: unknown;
  conditions?: unknown;
  actions?: unknown;
}): { ok: true; value: Parsed } | { ok: false; error: string } {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < RULE_LIMITS.nameMin) {
    return { ok: false, error: `Give the rule a name of at least ${RULE_LIMITS.nameMin} characters.` };
  }
  if (name.length > RULE_LIMITS.nameMax) {
    return { ok: false, error: `Keep the name under ${RULE_LIMITS.nameMax} characters.` };
  }

  const ceiling = Number(input.hourlyCeiling);
  if (!Number.isFinite(ceiling) || ceiling < RULE_LIMITS.ceilingMin || ceiling > RULE_LIMITS.ceilingMax) {
    return {
      ok: false,
      error: `The hourly ceiling must be between ${RULE_LIMITS.ceilingMin} and ${RULE_LIMITS.ceilingMax}.`,
    };
  }

  const trigger = parseTrigger(input.trigger);
  if (!trigger) {
    return {
      ok: false,
      error:
        "The trigger is incomplete. An event needs a key, a schedule needs an interval above zero and a record type.",
    };
  }

  const conditions = parseConditions(input.conditions);
  if (conditions === null) {
    return {
      ok: false,
      error: "A condition is incomplete — every test needs a field and an operator.",
    };
  }

  const actions = parseActions(input.actions);
  if (actions === null) {
    return {
      ok: false,
      error:
        "An action is incomplete. A notification needs a title, an email needs a template, a job needs a type and a title, and a webhook URL must start with https://.",
    };
  }
  if (actions.length === 0) {
    // Accepted by the engine, refused here. A rule with no actions evaluates
    // every candidate on every tick, writes a run row each time and does
    // nothing — indistinguishable, from the log, from a rule whose actions are
    // all failing.
    return { ok: false, error: "A rule needs at least one action, or it only ever writes log rows." };
  }
  if (actions.length > RULE_LIMITS.maxActions) {
    return { ok: false, error: `Keep a rule to ${RULE_LIMITS.maxActions} actions or fewer.` };
  }

  /**
   * The leaf ceiling, enforced where it was only ever claimed.
   *
   * `RULE_LIMITS` says both sides import it "so a form that accepts a value
   * the action will refuse cannot exist" — but `maxLeaves` appeared in exactly
   * one place, a `disabled` attribute on a button in the builder. A direct
   * call to this action stored a condition tree of any size, and that tree is
   * then re-evaluated against every swept row on every tick, forever.
   *
   * Counted across the whole tree rather than per group: nesting is the easy
   * way past a per-group cap.
   */
  const leaves = countLeaves(conditions);
  if (leaves > RULE_LIMITS.maxLeaves) {
    return {
      ok: false,
      error: `Keep a rule to ${RULE_LIMITS.maxLeaves} conditions or fewer — this one has ${leaves}.`,
    };
  }

  return { ok: true, value: { name, hourlyCeiling: Math.round(ceiling), trigger, conditions, actions } };
}

/**
 * A condition on a money field needs `money.view`, on top of
 * `automation.manage`: "amount is more than 5000 → notify me" reads an amount
 * the person may not see, one yes-or-no at a time. `subject` is null for an
 * event rule, which then counts a field as money if it is money anywhere.
 */
function moneyRefusal(ctx: StaffContext, conditions: unknown, subject: SubjectType | null, doing: string): string | null {
  const fields = moneyFieldsIn(conditions, subject);
  if (fields.length === 0 || ctx.capabilities.has("money.view")) return null;
  return `${doing} a rule that tests ${fields.join(", ")} needs finance access, because the answer gives the amount away. Ask someone with finance access, or remove that test.`;
}

function subjectOf(trigger: Trigger): SubjectType | null {
  return trigger.kind === "event" ? null : trigger.subject;
}

/**
 * Prisma's `InputJsonValue` cannot express these shapes.
 *
 * A condition leaf's `value` and an action's payload are `unknown` by design,
 * and an optional property typed `string | undefined` is not valid Json input
 * even though the serialiser drops it. The shapes are guaranteed by the
 * `parse*` guards above and re-validated by `parseRule` on the way back out —
 * the same cast `run.ts` and `starter-rules.ts` make, for the same reason.
 */
function asJson(value: unknown): Prisma.InputJsonValue {
  return value as unknown as Prisma.InputJsonValue;
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

export async function createRuleAction(input: {
  name?: unknown;
  hourlyCeiling?: unknown;
  trigger?: unknown;
  conditions?: unknown;
  actions?: unknown;
}): Promise<RuleActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    const parsed = parseDraft(input);
    if (!parsed.ok) return parsed;
    const refused = moneyRefusal(ctx, parsed.value.conditions, subjectOf(parsed.value.trigger), "Saving");
    if (refused) return { ok: false, error: refused };

    await mutateAs(ctx, {
      action: "automation_rule.create",
      entityType: "AutomationRule",
      metadata: { name: parsed.value.name, trigger: parsed.value.trigger.kind },
      run: (tx) =>
        tx.automationRule.create({
          data: {
            name: parsed.value.name,
            trigger: asJson(parsed.value.trigger),
            conditions: asJson(parsed.value.conditions),
            actions: asJson(parsed.value.actions),
            hourlyCeiling: parsed.value.hourlyCeiling,
            // Enabled and in dry run, always, with no way to skip it from this
            // form. A new rule has never been read back by anybody, and arming
            // it in the same click that writes it is how a mistyped condition
            // emails a whole table. Enabled matters too: a disabled dry-run
            // rule writes no trace at all, so there would be nothing to review
            // before going live.
            enabled: true,
            dryRun: true,
            // The cutover owner holds every capability but has no StaffMember
            // row, and `createdById` is a foreign key — storing an `env:` id
            // would fail the insert. `audit.ts` drops them for the same reason.
            createdById: ctx.staffId.startsWith("env:") ? null : ctx.staffId,
          },
          select: { id: true, name: true },
        }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `"${parsed.value.name}" saved, enabled and in dry run. Read a few of its traces, then take it live.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateRuleAction(
  id: string,
  input: {
    name?: unknown;
    hourlyCeiling?: unknown;
    trigger?: unknown;
    conditions?: unknown;
    actions?: unknown;
  },
): Promise<RuleActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    if (!id) return { ok: false, error: "Which rule?" };
    const parsed = parseDraft(input);
    if (!parsed.ok) return parsed;
    const refused = moneyRefusal(ctx, parsed.value.conditions, subjectOf(parsed.value.trigger), "Saving");
    if (refused) return { ok: false, error: refused };

    const before = await prisma.automationRule.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        trigger: true,
        conditions: true,
        actions: true,
        hourlyCeiling: true,
        dryRun: true,
      },
    });
    if (!before) return { ok: false, error: "That rule no longer exists." };

    /**
     * A campaign keeps its saved view through an edit made here. The builder
     * writes a bare schedule trigger, and without `viewId` the rule stops being
     * a campaign: gone from the campaigns page, and without send-once, so its
     * next sweep would re-mail everybody it had already reached.
     */
    const kept = before.trigger as { viewId?: unknown; viewName?: unknown } | null;
    const trigger =
      isCampaignTrigger(before.trigger) && parsed.value.trigger.kind === "schedule"
        ? {
            ...parsed.value.trigger,
            viewId: kept?.viewId,
            ...(typeof kept?.viewName === "string" ? { viewName: kept.viewName } : {}),
          }
        : parsed.value.trigger;

    await mutateAs(ctx, {
      action: "automation_rule.update",
      entityType: "AutomationRule",
      entityId: id,
      before,
      metadata: { name: parsed.value.name, wasLive: !before.dryRun },
      run: (tx) =>
        tx.automationRule.update({
          where: { id },
          data: {
            name: parsed.value.name,
            trigger: asJson(trigger),
            conditions: asJson(parsed.value.conditions),
            actions: asJson(parsed.value.actions),
            hourlyCeiling: parsed.value.hourlyCeiling,
            // An edit clears the last error. It describes a version of the rule
            // that no longer exists, and leaving it beside the new one sends
            // somebody chasing a fault that was just rewritten.
            lastError: null,
          },
          select: { id: true },
        }),
    });

    /**
     * A condition rule remembers each record's last answer. Changed
     * conditions are a new question, so the old answers go: the next sweep
     * records fresh ones rather than firing on every record the edit made
     * true. Compared through the same parsers, so key order cannot differ.
     */
    const sameQuestion =
      JSON.stringify(parseTrigger(before.trigger)) === JSON.stringify(parsed.value.trigger) &&
      JSON.stringify(parseConditions(before.conditions)) === JSON.stringify(parsed.value.conditions);
    if (!sameQuestion && (await tableReady("AutomationConditionState"))) {
      await prisma.automationConditionState.deleteMany({ where: { ruleId: id } });
    }

    revalidatePath(PATH);
    return {
      ok: true,
      message: before.dryRun
        ? `"${parsed.value.name}" saved. Still in dry run.`
        : `"${parsed.value.name}" saved — and it is LIVE, so the change is already in effect.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Arm or stop one rule.
 *
 * Re-enabling clears `autoDisabledAt` and `autoDisabledReason`, which the
 * ceiling wrote when it turned the rule off. Left in place they would make a
 * running rule read as auto-disabled for the rest of its life, and the console
 * would be explaining a fault that has been dealt with.
 */
export async function setRuleEnabledAction(id: string, enabled: boolean): Promise<RuleActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    if (!id) return { ok: false, error: "Which rule?" };

    const before = await prisma.automationRule.findUnique({
      where: { id },
      select: { id: true, name: true, enabled: true, dryRun: true, autoDisabledReason: true },
    });
    if (!before) return { ok: false, error: "That rule no longer exists." };

    await mutateAs(ctx, {
      action: enabled ? "automation_rule.enable" : "automation_rule.disable",
      entityType: "AutomationRule",
      entityId: id,
      before,
      metadata: { name: before.name, clearedAutoDisable: enabled && before.autoDisabledReason !== null },
      run: (tx) =>
        tx.automationRule.update({
          where: { id },
          data: enabled
            ? { enabled: true, autoDisabledAt: null, autoDisabledReason: null }
            : { enabled: false },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);
    if (!enabled) return { ok: true, message: `"${before.name}" is off. Its history is kept.` };
    return {
      ok: true,
      message: before.dryRun
        ? `"${before.name}" is on, in dry run.`
        : `"${before.name}" is on and LIVE — it can act on the next matching record.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Move a rule between rehearsing and live.
 *
 * Leaving dry run is the consequential direction and the only one that asks for
 * a reason: everything the rule describes starts happening to real records,
 * with no further confirmation, from the next matching row onwards. Going INTO
 * dry run needs nothing — it is the brake, and a brake with a form in front of
 * it does not get pulled in time.
 */
export async function setRuleDryRunAction(
  id: string,
  dryRun: boolean,
  reason?: string,
): Promise<RuleActionResult> {
  try {
    if (!id) return { ok: false, error: "Which rule?" };

    const ctx = dryRun
      ? await requireCapability("automation.manage")
      : await requireConfirmed("automation.manage", reason ?? "");

    const before = await prisma.automationRule.findUnique({
      where: { id },
      select: { id: true, name: true, dryRun: true, enabled: true, runCount: true },
    });
    if (!before) return { ok: false, error: "That rule no longer exists." };

    await mutateAs(ctx, {
      action: dryRun ? "automation_rule.dry_run" : "automation_rule.go_live",
      entityType: "AutomationRule",
      entityId: id,
      before,
      reason: dryRun ? undefined : reason,
      metadata: { name: before.name, rehearsedRuns: before.runCount },
      run: (tx) => tx.automationRule.update({ where: { id }, data: { dryRun }, select: { id: true } }),
    });

    revalidatePath(PATH);
    if (dryRun) return { ok: true, message: `"${before.name}" is back in dry run. It writes traces only.` };
    return {
      ok: true,
      message: before.enabled
        ? `"${before.name}" is LIVE. It will act on the next matching record.`
        : `"${before.name}" is live but switched off — turn it on when you want it running.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Delete a rule, and with it every run it ever logged.
 *
 * `AutomationRun.rule` cascades, so this is not the reversible act it looks
 * like: the trace that proves what the rule did to which record goes too, and
 * that trace is the only record of a dry-run week or of the actions a live rule
 * took. Hence the typed reason. Switching a rule off has the same effect on
 * what runs and keeps all of it, which is what the message says.
 */
export async function deleteRuleAction(id: string, reason: string): Promise<RuleActionResult> {
  try {
    if (!id) return { ok: false, error: "Which rule?" };
    const ctx = await requireConfirmed("automation.manage", reason ?? "");

    const before = await prisma.automationRule.findUnique({
      where: { id },
      select: { id: true, name: true, enabled: true, dryRun: true, runCount: true },
    });
    if (!before) return { ok: false, error: "That rule no longer exists." };

    const runs = await prisma.automationRun.count({ where: { ruleId: id } });

    await mutateAs(ctx, {
      action: "automation_rule.delete",
      entityType: "AutomationRule",
      entityId: id,
      before,
      reason,
      // The run count goes on the audit row because the rows themselves are
      // about to be gone: afterwards this number is the only evidence of how
      // much history the delete took with it.
      metadata: { name: before.name, runsDeleted: runs },
      run: (tx) => tx.automationRule.delete({ where: { id }, select: { id: true } }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `"${before.name}" deleted, along with ${runs} run${runs === 1 ? "" : "s"} of its history.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Test it on one record                                                      */
/* -------------------------------------------------------------------------- */

type RowReader = {
  findUnique(args: { where: { id: string } }): Promise<Record<string, unknown> | null>;
};

/**
 * The subject's table, for a test run.
 *
 * A switch rather than a lookup object, matching `actions.ts`: it touches only
 * the delegate it needs. The cast is there because a union of seven Prisma
 * delegates resolves `findUnique` to `never` — each member's argument type
 * differs — even though every one of them has it.
 */
function rowsOf(type: SubjectType): RowReader {
  switch (type) {
    case "Lead":
      return prisma.lead as unknown as RowReader;
    case "Tutor":
      return prisma.tutor as unknown as RowReader;
    case "StudentProfile":
      return prisma.studentProfile as unknown as RowReader;
    case "Payment":
      return prisma.payment as unknown as RowReader;
    case "TuitionPackage":
      return prisma.tuitionPackage as unknown as RowReader;
    case "DemoBooking":
      return prisma.demoBooking as unknown as RowReader;
    case "WorkItem":
      return prisma.workItem as unknown as RowReader;
  }
}

/**
 * The record-scope kind behind a subject table, so a test reads only a record
 * the lists would show this person.
 *
 * ponytail: Payment and TuitionPackage have no record kind yet, so they are
 * unchecked here (a money test on them is still refused by `moneyRefusal`).
 * Add them when record-scope learns them.
 */
const SUBJECT_RECORD: Partial<Record<SubjectType, Parameters<typeof inTerritory>[1]>> = {
  Lead: "demandLead",
  Tutor: "tutor",
  StudentProfile: "student",
  DemoBooking: "demoBooking",
  WorkItem: "workItem",
};

/**
 * Run a rule against one real record, taking no action.
 *
 * `dryRun: true` is passed regardless of what the rule is set to, so a test of
 * a LIVE rule is still a rehearsal. That is the whole contract of this button:
 * an operator checking a live rule against a real record must not be the reason
 * that record gets emailed.
 *
 * It writes an `AutomationRun` row, like every other run — the trace belongs in
 * the log next to the rest, and `ceiling.ts` counts dry runs against their own
 * budget, so testing cannot eat a live rule's allowance.
 *
 * Nothing is reported as a match until the conditions actually match: `status`
 * carries `skipped` in that case, which is how an operator learns that the rule
 * they just wrote does not select the record they had in mind.
 */
export async function testRuleAction(
  id: string,
  subjectId: string,
  subjectType?: string,
): Promise<RuleTestResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    if (!id) return { ok: false, error: "Which rule?" };

    const trimmedId = subjectId?.trim() ?? "";
    if (!trimmedId) return { ok: false, error: "Paste the id of one record to test against." };

    const row = await prisma.automationRule.findUnique({
      where: { id },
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
    });
    if (!row) return { ok: false, error: "That rule no longer exists." };

    const rule = parseRule(row);
    if (!rule) {
      return {
        ok: false,
        error:
          "This rule's trigger, conditions or actions cannot be read, so the engine skips it. Open it in the builder and save it again.",
      };
    }

    // A scheduled or condition rule names its own record type; an event rule
    // does not, because the event carries the subject with it — so for those
    // the operator has to say which table the id belongs to.
    const resolved =
      rule.trigger.kind === "event"
        ? isSubjectType(subjectType)
          ? subjectType
          : null
        : rule.trigger.subject;
    if (!resolved) {
      return { ok: false, error: "Choose which kind of record that id belongs to." };
    }
    // Before the record is read: "did it match?" against one named payment is
    // that payment's amount, answered for someone who may not see it.
    const refused = moneyRefusal(ctx, rule.conditions, resolved, "Testing");
    if (refused) return { ok: false, error: refused };
    // Also before the read: a pasted id outside their territory or record
    // reach is answered as if it did not exist, like every other named record.
    const kind = SUBJECT_RECORD[resolved];
    if (kind && !(await inTerritory(ctx, kind, trimmedId))) {
      return { ok: false, error: `No ${resolved} has the id ${trimmedId}.` };
    }

    // The whole row, with no `select`. A condition may name any column, and a
    // narrow projection would make those leaves read as MISSING — every
    // operator but "has a value" is false against a missing field, so the test
    // would report a confident "no match" caused by the test itself. None of
    // the seven subject tables carries a password hash; that rule is about
    // `User` and `StaffMember`, which are not subjects.
    const subject = await rowsOf(resolved).findUnique({ where: { id: trimmedId } });
    if (!subject) {
      return { ok: false, error: `No ${resolved} has the id ${trimmedId}.` };
    }

    const result = await runRule(rule, {
      ruleId: rule.id,
      subjectType: resolved,
      subjectId: trimmedId,
      subject,
      dryRun: true,
      hop: 0,
      parentRunId: null,
      now: new Date(),
    });

    /**
     * The test itself is audited.
     *
     * It is a dry run, so nothing it reports was actually done — but it reads
     * a whole live record, including columns the console masks elsewhere, and
     * it reports whether a specific named person or payment matches a rule.
     * That is a read worth being able to account for, and every other
     * mutation in this file leaves a trace while this one left none: "who ran
     * a test against which customer?" had no answer at all.
     *
     * Written after the run, not around it: `mutateAs` opens a transaction,
     * and `runRule` makes its own writes plus a gateway-free but still
     * multi-query sweep. Holding a transaction open across all of that would
     * tie up a connection from a pool of a hundred for the duration of a
     * test an operator may run repeatedly.
     */
    await mutateAs(ctx, {
      action: "automation.rule_tested",
      entityType: "AutomationRule",
      entityId: rule.id,
      metadata: {
        ruleName: rule.name,
        subjectType: resolved,
        subjectId: trimmedId,
        status: result.status,
        matched: result.status !== "skipped",
      },
      // Nothing to change: the audit row IS the record of this action.
      run: async () => ({ tested: rule.id }),
    }).catch(() => {
      // A failed trace must not turn a successful rehearsal into an error the
      // operator cannot act on. The run itself is already in AutomationRun.
      console.error(`[automation] could not audit the test of rule ${rule.id}`);
    });

    revalidatePath(PATH);
    return {
      ok: true,
      status: result.status,
      steps: result.steps,
      matched: result.status !== "skipped",
      error: result.error,
      sentence:
        result.status === "skipped"
          ? `${rule.name} did not match this ${resolved}. Nothing would have happened.`
          : `${rule.name} matched this ${resolved}. Below is what it would have done.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Starter set, and the stop button                                           */
/* -------------------------------------------------------------------------- */

/**
 * Install the seven rules from the plan.
 *
 * `seedStarterRules` owns the definitions and the idempotence — it skips names
 * that already exist, so an operator who has since raised a ceiling or added a
 * condition does not have their work reverted by a second click.
 *
 * It runs on the global client rather than on `tx`, which is the one place in
 * this file where the write and its audit row are not strictly atomic. The
 * alternative was restating the seven rules' insert policy here, giving the
 * starter set two writers that can disagree about `dryRun` — a worse bug than
 * the one it would fix, given the operation is idempotent and reports what it
 * did.
 */
export async function seedStarterRulesAction(): Promise<RuleActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");

    const result = await mutateAs(ctx, {
      action: "automation_rule.seed_starters",
      entityType: "AutomationRule",
      run: () => seedStarterRules(),
    });

    revalidatePath(PATH);
    if (result.created === 0) {
      return { ok: true, message: "All seven starter rules were already here. Nothing changed." };
    }
    return {
      ok: true,
      message: `${result.created} starter rule${result.created === 1 ? "" : "s"} installed, enabled and in dry run.${
        result.skipped.length > 0 ? ` ${result.skipped.length} already existed and were left alone.` : ""
      }`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Halt or resume every rule at once.
 *
 * Both directions need a reason. Stopping everything is obviously a decision;
 * resuming is the same decision in reverse, taken while whatever caused the
 * halt may still be true, and the audit trail is meant to read as a pair — who
 * stopped it and why, then who judged it safe to start again.
 *
 * `setKillSwitch` does the write, on the global client rather than on `tx`. It
 * owns the shape of the stored value and the create-only `isPublic: false` that
 * keeps operational state out of the public settings payload; a second writer
 * for the row the engine reads on every single run is exactly what its own doc
 * comment warns against. The ordering that matters still holds — the switch is
 * thrown before the audit row is written, so a failed log leaves automation
 * stopped with the error on screen, never running while reading as stopped.
 */
export async function setKillSwitchAction(on: boolean, reason: string): Promise<RuleActionResult> {
  try {
    const ctx = await requireConfirmed("automation.manage", reason ?? "");
    const trimmed = reason.trim();

    await mutateAs(ctx, {
      action: on ? "automation.kill_switch.on" : "automation.kill_switch.off",
      entityType: "SiteSetting",
      reason: trimmed,
      metadata: { on },
      run: () => setKillSwitch(on, trimmed),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: on
        ? "Automation is halted. Every rule records a killed run and takes no action."
        : "Automation resumed. Rules act on the next matching record.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

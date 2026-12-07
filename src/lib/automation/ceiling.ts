/**
 * The per-rule hourly ceiling, and what happens when a rule crosses it.
 *
 * The loop guard catches a rule that re-triggers itself. This catches the
 * other shape of runaway, the one that is not a loop at all: a condition rule
 * whose subject query matches far more rows than its author imagined, or a
 * scheduled rule set to every minute against a growing table. Nothing about
 * either is circular, so no hop count will stop them -- they are simply a rule
 * doing exactly what it was told, to four thousand records.
 *
 * Crossing the ceiling disables the rule rather than throttling it. A rule
 * silently running at a reduced rate is a rule whose author believes it works,
 * and the half of the records it reached are now in a different state from the
 * half it did not. Off, loudly, with a reason an operator can read is the
 * recoverable outcome.
 */

import type { StaffLevel } from "@prisma/client";

import { prisma } from "@/lib/db";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Who hears about an auto-disabled rule.
 *
 * Oversight means the `automation.manage` capability. Two routes to it: the
 * levels that hold it in their baseline, and anybody granted it explicitly.
 *
 * The levels are spelled out here rather than derived from the capability
 * catalogue because that catalogue lives under `src/app/admin/_lib` and
 * nothing in `src/lib` reaches into the admin app tree -- a dependency this
 * one notification is not worth introducing. The cost of the duplication is
 * bounded: if the baseline ever changes, the explicit-grant arm below still
 * finds the right people, and the worst case is telling a lead about a rule
 * they no longer administer.
 *
 * Annotated with the Prisma enum, not left to inference: `level` is an enum
 * column and a bare `string[]` is not assignable to the `in` filter, which
 * fails the build on TS2322 with values that are perfectly correct.
 */
const OVERSIGHT_LEVELS: StaffLevel[] = ["owner", "lead"];

const OVERSIGHT_CAPABILITY = "automation.manage";

/**
 * How many runs this rule has started in the hour ending at `now`, and whether
 * it may start another.
 *
 * A rolling hour, not a clock hour. A rule that fires 99 times at 10:59 and 99
 * times at 11:01 has run 198 times in two minutes and would pass a ceiling of
 * 100 measured per calendar hour, which is the whole thing this is meant to
 * notice.
 *
 * `used >= hourlyCeiling` rather than `>`, so a ceiling of N permits N runs an
 * hour, and a ceiling of 0 means a rule that may not run at all -- a useful
 * state for a rule being held pending review.
 */
export async function withinCeiling(
  ruleId: string,
  hourlyCeiling: number,
  now: Date,
  dryRun = false,
): Promise<{ ok: boolean; used: number }> {
  /**
   * Counted within the same MODE, not across both.
   *
   * The ceiling exists to bound real actions, and a dry run takes none — so
   * letting dry runs fill the budget meant a dry-run week could exhaust the
   * allowance of a rule that had never done anything, then trip it. Counting
   * each mode against itself keeps the live budget about live actions, while
   * still letting a dry run demonstrate that it WOULD have crossed the line,
   * which is the whole value of rehearsing it.
   *
   * ## And counted by ACTION, not by evaluation
   *
   * `skipped` means the conditions did not match. Nothing was sent, assigned
   * or changed; the rule looked at a row and walked past it. Counting those
   * against the ceiling was a real defect, found by running the engine against
   * live data rather than by any test:
   *
   *   Tutor profile reminder (3 days)   ceiling 50   runs 51   skipped 50
   *
   * Fifty non-matching rows consumed the entire allowance, the sweep tripped
   * at row 51 of 94, and the tutors at positions 51-94 — who may well have
   * been the ones that matched — were never looked at. Worse, in live mode
   * crossing the ceiling DISABLES the rule and pages staff, so a rule would
   * switch itself off, permanently, for doing nothing at all. And it is
   * self-concealing: "rule auto-disabled, ceiling crossed" reads as a safety
   * rail working correctly.
   *
   * `ceiling` rows are excluded too, because counting the trip record toward
   * the thing that trips it is circular.
   *
   * What remains — `ok`, `failed`, `looped`, `killed` — is every run that
   * reached its actions. A failed action still did something: it sent the
   * email that bounced. That is exactly what a ceiling is for.
   */
  const used = await prisma.automationRun.count({
    where: {
      ruleId,
      dryRun,
      status: { notIn: ["skipped", "ceiling"] },
      startedAt: { gte: new Date(now.getTime() - HOUR_MS) },
    },
  });

  return { ok: used < hourlyCeiling, used };
}

/**
 * Disable the rule and tell the people who own it.
 *
 * `enabled: true` sits in the WHERE, not in an `if` above it. Two workers can
 * cross the ceiling on the same rule in the same instant; with a read-then-
 * write both would see an enabled rule, both would disable it, and both would
 * notify, which is how a safety rail teaches operators to ignore their inbox.
 * The guarded `updateMany` makes the database the arbiter -- exactly one call
 * reports a row changed, and only that one carries on.
 *
 * That guard is also why the notifications are written directly instead of
 * through `raiseNotification`, which de-duplicates on
 * `kind` + subject + recipient. Here that would be the wrong rule: an operator
 * who fixes a rule and switches it back on, only for it to trip again next
 * week, needs to hear about it again -- and the natural key for both trips is
 * identical. The update guard already gives the stronger guarantee the dedupe
 * was standing in for, which is one notification per actual disable.
 *
 * The disable is allowed to throw and the notice is not. They are not the same
 * kind of failure: a rule that could not be switched off is still running and
 * the caller has to see that, whereas a notice that could not be written costs
 * an inbox entry on a rule that is already safely stopped. Wrapping both would
 * turn the first into silence.
 */
export async function tripCeiling(ruleId: string, used: number, now: Date): Promise<void> {
  const disabled = await prisma.automationRule.updateMany({
    where: { id: ruleId, enabled: true },
    data: {
      enabled: false,
      autoDisabledAt: now,
      autoDisabledReason: `Hourly action ceiling crossed: ${used} runs in the hour to ${now.toISOString()}.`,
    },
  });

  // Somebody else won the race and has already notified. Returning here is
  // reading the outcome of the guarded write, not re-checking a condition.
  if (disabled.count === 0) return;

  try {
    const rule = await prisma.automationRule.findUnique({
      where: { id: ruleId },
      select: { name: true },
    });

    const overseers = await prisma.staffMember.findMany({
      where: {
        status: "active",
        OR: [
          { level: { in: OVERSIGHT_LEVELS } },
          {
            grants: {
              some: {
                capability: OVERSIGHT_CAPABILITY,
                OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
              },
            },
          },
        ],
      },
      select: { id: true },
    });

    if (overseers.length === 0) return;

    await prisma.notification.createMany({
      data: overseers.map((staff) => ({
        staffId: staff.id,
        kind: "automation.ceiling_tripped",
        title: `Automation disabled: ${rule?.name ?? ruleId}`,
        body: `This rule started ${used} runs in an hour and crossed its ceiling, so it has been switched off. Check what it was matching before switching it back on.`,
        href: `/admin/automation/${ruleId}`,
        priority: "urgent",
        subjectType: "AutomationRule",
        subjectId: ruleId,
      })),
    });
  } catch {
    // Swallowed deliberately -- see the note above. The rule is already off,
    // and `autoDisabledReason` records why for whoever opens the console next.
  }
}

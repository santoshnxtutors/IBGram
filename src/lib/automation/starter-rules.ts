import "server-only";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import type { Action, ConditionNode, Trigger } from "./types";

/**
 * The seven rules Phase 6 ships with, as data.
 *
 * An empty automation engine is a feature nobody switches on: the builder is
 * judged on whether it can express something real, and the only way to prove
 * that is to express the seven rules the plan already asked for. They are also
 * the worked examples an operator copies, which is why each one is written the
 * way a rule SHOULD be written rather than the shortest way that passes.
 *
 * Four constraints shaped every condition below, and none of them is obvious
 * from reading the types:
 *
 *   - Every leaf names a column that exists on the subject row, taken from
 *     `database/prisma/schema.prisma`. `conditions.ts` reports a field the
 *     record does not carry as MISSING, and every op but `is-set`/`is-empty`
 *     is false against it. So a mistyped or derived field name is not an
 *     error — it is a rule that never fires and never says why, which is the
 *     worst failure this engine has. Two consequences: there is no
 *     `sessionsRemaining` leaf anywhere here (no such column, and a leaf
 *     cannot subtract one column from another), and whatever loads a subject
 *     for a scheduled sweep must SELECT the columns these rules name.
 *
 *   - `toMinutes` in `conditions.ts` refuses a negative value, deliberately.
 *     So "24 hours before a booking" — a window in the FUTURE — cannot be
 *     written as a time condition at all. Where the plan needs one, the rule
 *     keys off a stamp that an existing sweep writes when the moment arrives
 *     (`DemoBooking.reminder24SentAt`, `reminder1SentAt`), rather than trying
 *     to do future arithmetic the evaluator does not support.
 *
 *   - Where there is no "already handled" stamp to guard on, the condition
 *     carries an upper bound as wide as the schedule interval. A scheduled
 *     rule re-evaluates every tick, so "created more than 2 hours ago" alone
 *     matches the same lead on every tick for the rest of its life; "between 2
 *     and 3 hours ago", swept hourly, matches it once. The guard is in the
 *     condition, where the engine applies it, not in a wrapper somewhere.
 *
 *   - No rule names a `staffId`. A staff id written into seed data is correct
 *     on exactly the machine it was written on and dangling everywhere else,
 *     including production. Recipient resolution belongs to the action
 *     executor, which can read the subject's owner.
 *
 * `hourlyCeiling` is sized against what `ceiling.ts` actually counts, which is
 * RUNS in a rolling hour — including the runs that matched nothing, by design:
 * it is a rate limit on the rule, not a budget for its actions. So the number
 * to size against is rows EVALUATED per hour, not rows acted on, and for the
 * scheduled rules that is the candidate set the scheduler hands over on each
 * tick. These numbers assume it hands over candidates rather than whole
 * tables; a sweep that evaluated every tutor row against every tutor rule
 * would auto-disable the rule on its first pass, which is a scheduler fault
 * that no ceiling here can fix. The event-triggered rules are the opposite
 * case — one run per event — so their ceilings mean what they look like.
 *
 * The plan lists seven rules; two of them name two moments each (24h and 1h,
 * day 3 and day 7). Each stays ONE rule with an `any` over the two windows,
 * because a rule has one trigger and therefore one schedule, and because the
 * two moments share a message and a ceiling. Splitting them would give an
 * operator two rows to keep in step for one conversation.
 */
export const STARTER_RULES: Array<{
  name: string;
  trigger: Trigger;
  conditions: ConditionNode;
  actions: Action[];
  hourlyCeiling: number;
}> = [
  /**
   * Tells the student their demo is coming up, at the two marks the plan names.
   *
   * It does NOT decide when a reminder is due. `src/lib/demos/sweep.ts` already
   * owns that: it finds bookings crossing the 24-hour and 1-hour marks, stamps
   * the matching column so a retry cannot send twice, and raises a desk
   * notification — explicitly leaving the student-facing mail as a hook,
   * because a sweep that started mailing the whole table on its first run is
   * how a sending domain gets suspended. This rule is that hook, so it reads
   * the stamp as the due signal instead of recomputing it. A null stamp cannot
   * satisfy a time op (`toTime` declines anything that is not a date), so no
   * `is-set` companion leaf is needed.
   *
   * The 15-minute window matches the 15-minute schedule: each stamp is fresh
   * for exactly one tick, so each booking is mailed once per mark. A missed
   * tick therefore drops a reminder rather than sending two, which is the
   * right way round for mail going to a parent.
   *
   * It does NOT write two different emails. "Tomorrow" versus "in an hour" is
   * the template's job — it has the booking time — and duplicating that choice
   * in the rule would mean two rows to edit when the wording changes.
   */
  {
    name: "Demo reminder — 24h and 1h before",
    trigger: { kind: "schedule", everyMinutes: 15, subject: "DemoBooking" },
    conditions: {
      all: [
        // A cancelled, completed or no-show booking has nothing to remind
        // anybody about, and `rescheduled` means a later booking holds the
        // real time.
        { field: "status", op: "in", value: ["requested", "confirmed"] },
        {
          any: [
            { field: "reminder24SentAt", op: "newer-than-minutes", value: 15 },
            { field: "reminder1SentAt", op: "newer-than-minutes", value: 15 },
          ],
        },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "demo.reminder" }],
    // Four ticks an hour over the bookings in the next day, most of which are
    // evaluated and skipped because their stamp is not fresh. A desk running
    // twenty demos a day sits near 160; past 300 something is sweeping far
    // more than the day ahead.
    hourlyCeiling: 300,
  },

  /**
   * Catches an enquiry nobody has answered and puts it in front of a human.
   *
   * It does NOT replace `src/lib/leads/breach.ts`. That sweep escalates against
   * an SLA policy, and its query requires `slaDueAt` — which is stamped at
   * assignment, from a policy. A lead that arrived with no policy attached has
   * no due date, so the breach sweep cannot see it, and it can sit untouched
   * forever. `slaDueAt is-empty` is what keeps the two from both escalating the
   * same lead: this rule covers exactly the gap, and a policy-governed lead is
   * left to the sweep that knows its minutes and its escalation target.
   *
   * It does NOT stamp `escalatedAt`. A `set-field` action carries a literal
   * value and there is no way to write "now", so the one-hour window is the
   * idempotence guard instead: swept hourly, a lead falls inside "older than
   * 120, newer than 180 minutes" for one tick.
   */
  {
    name: "Unanswered lead — escalate at 2 hours",
    trigger: { kind: "schedule", everyMinutes: 60, subject: "Lead" },
    conditions: {
      all: [
        { field: "firstResponseAt", op: "is-empty" },
        { field: "closedAt", op: "is-empty" },
        { field: "slaDueAt", op: "is-empty" },
        { field: "createdAt", op: "older-than-minutes", value: 120 },
        { field: "createdAt", op: "newer-than-minutes", value: 180 },
      ],
    },
    actions: [
      {
        type: "notify",
        title: "Lead unanswered for two hours",
        body: "This enquiry has had no first response and no SLA policy to escalate it. Pick it up or hand it to someone who can.",
        priority: "urgent",
      },
      {
        type: "create-job",
        jobType: "call",
        title: "Call an enquiry that has waited two hours",
        dueInMinutes: 60,
      },
    ],
    // One tick an hour over the open, unanswered, unrouted leads. Two hundred
    // of those on a tutoring desk is a routing fault to fix at the source, not
    // a backlog to work through one urgent notification at a time.
    hourlyCeiling: 200,
  },

  /**
   * Nudges a tutor who signed up and never finished verification.
   *
   * Both marks live in one rule, as two windows under an `any`: same message,
   * same ceiling, one row to switch off. Each window is a day wide and the
   * sweep is daily, so a tutor is nudged once on day 3 and once on day 7 and
   * then left alone — there is no "nudged at" column to guard on, so the
   * windows are the guard.
   *
   * It does NOT touch `approved`, and it does NOT nudge an archived or
   * soft-deleted profile. `verified` is the tutor's own paperwork, which a
   * nudge can move; `approved` is our decision about them, which a nudge
   * cannot, and mailing somebody about a decision they are waiting on us for
   * reads as a demand.
   */
  {
    name: "Unverified tutor nudge — day 3 and day 7",
    trigger: { kind: "schedule", everyMinutes: 1440, subject: "Tutor" },
    conditions: {
      all: [
        { field: "verified", op: "eq", value: false },
        { field: "deletedAt", op: "is-empty" },
        { field: "status", op: "in", value: ["draft", "active"] },
        {
          any: [
            {
              all: [
                { field: "createdAt", op: "older-than-minutes", value: 4320 },
                { field: "createdAt", op: "newer-than-minutes", value: 5760 },
              ],
            },
            {
              all: [
                { field: "createdAt", op: "older-than-minutes", value: 10080 },
                { field: "createdAt", op: "newer-than-minutes", value: 11520 },
              ],
            },
          ],
        },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "tutor.verification_nudge" }],
    // Sized to the unverified backlog, not to the nudges. A directory
    // accumulates profiles that never finished verification, every one of them
    // is a candidate the daily tick evaluates, and all of those runs land in
    // the same hour — a ceiling set to the handful actually mailed would
    // disable this rule on its first pass.
    hourlyCeiling: 400,
  },

  /**
   * Asks a family about a top-up before the teaching stops.
   *
   * Event-triggered, not scheduled, and this is the one rule that depends on
   * something outside this file. "Two sessions left" is `sessionsTotal` minus
   * `sessionsUsed`, and a condition leaf compares a column to a literal — it
   * cannot subtract one column from another. A `sessionsRemaining` leaf would
   * name a column that does not exist and the rule would silently never fire,
   * so the threshold stays where the arithmetic already lives:
   * `LOW_BALANCE_SESSIONS` and `isLowBalance` in `src/lib/packages/balance.ts`.
   * Whatever increments `sessionsUsed` emits `package.low_balance` when that
   * predicate turns true — the same key the existing staff notification uses.
   *
   * It does NOT notify the desk. `lowBalanceNotification` already does that,
   * once per package, keyed on kind plus subject id. This rule is the
   * family-facing half, which nothing sends today.
   */
  {
    name: "Package low — 2 sessions left",
    trigger: { kind: "event", event: "package.low_balance" },
    conditions: {
      // Re-checked here rather than trusted from the event: an exhausted,
      // expired or transferred package needs a different conversation, and a
      // "you are nearly out" mail about a package that ran out last month is
      // worse than silence.
      all: [{ field: "status", op: "eq", value: "active" }],
    },
    actions: [{ type: "email", to: "subject", templateKey: "package.low_balance" }],
    // One run per event, so this reads directly: sessions are delivered across
    // the day, not all at once, and sixty packages reaching their last two in
    // one hour is a backfill or a double-increment bug.
    hourlyCeiling: 60,
  },

  /**
   * Turns a failed payment into somebody's job to chase.
   *
   * It does NOT retry the charge, refund anything or touch the amount. A failed
   * payment is a conversation — a card that bounced, a bank that declined —
   * and the useful automation is making sure a person calls back today. Money
   * moves only from a human action with a typed reason.
   */
  {
    name: "Payment failed — raise a call-back job",
    trigger: { kind: "event", event: "payment.failed" },
    conditions: {
      // The event names a payment; the condition proves the row still says
      // `failed`. A retry that succeeded between the webhook and this run must
      // not raise a job telling somebody to chase a payment we have.
      all: [{ field: "status", op: "eq", value: "failed" }],
    },
    actions: [
      {
        type: "create-job",
        jobType: "call",
        title: "Call back about a failed payment",
        dueInMinutes: 240,
      },
    ],
    // Deliberately tight, and meaningful because one event is one run: thirty
    // failed payments in an hour is a gateway incident, and the right response
    // to an incident is a stopped rule and an urgent notification — not three
    // hundred call-back jobs somebody then has to cancel one by one.
    hourlyCeiling: 30,
  },

  /**
   * Asks for a review a day after the class, while it is still fresh.
   *
   * The subject is a DemoBooking because that is the only completed teaching
   * event this schema records. Paid sessions are a counter on `TuitionPackage`
   * — `sessionsUsed` — with no row and no timestamp per session, so there is
   * nothing to date a review request from. When a per-session row exists, this
   * rule gains a sibling; until then it deliberately covers demos only, rather
   * than pretending to cover every class.
   *
   * The daily sweep plus a day-wide window is the guard: there is no
   * "review requested at" column, and a 24-hour lower bound on its own would
   * ask the same family again every day forever.
   */
  {
    name: "Review request — 24h after a completed class",
    trigger: { kind: "schedule", everyMinutes: 1440, subject: "DemoBooking" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "completed" },
        { field: "scheduledAt", op: "older-than-minutes", value: 1440 },
        { field: "scheduledAt", op: "newer-than-minutes", value: 2880 },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "review.request" }],
    // A day's completed demos are a handful, but the tick evaluates every
    // completed booking the scheduler offers and skips the ones outside the
    // window, so the headroom is for the evaluations rather than the mail.
    hourlyCeiling: 300,
  },

  /**
   * Takes a long-silent tutor out of the directory.
   *
   * `updatedAt` is a proxy for activity, and an imperfect one: an admin editing
   * a profile resets the clock on somebody who has not logged in for months.
   * It is the only activity signal `Tutor` carries — there is no `lastActiveAt`
   * column — and it errs toward NOT pausing, which is the safe direction for a
   * mistake. A real last-seen stamp on the tutor's own account would replace
   * this condition without changing the actions.
   *
   * Pausing is itself the idempotence guard: the status moves out of `active`,
   * so the condition stops matching, and the write bumps `updatedAt` as well.
   * The pause runs before the notification because the state change is the
   * point and the notice is the courtesy.
   *
   * It does NOT archive, soft-delete or unpublish anything. `paused` is
   * reversible from the console in one click; everything else needs a person.
   */
  {
    name: "Tutor inactive 30 days — pause visibility",
    trigger: { kind: "schedule", everyMinutes: 1440, subject: "Tutor" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "active" },
        { field: "deletedAt", op: "is-empty" },
        { field: "updatedAt", op: "older-than-minutes", value: 43200 },
      ],
    },
    actions: [
      { type: "set-field", field: "status", value: "paused" },
      {
        type: "notify",
        title: "A tutor was paused after 30 days of inactivity",
        body: "Their profile is hidden until somebody reactivates it. If they are still teaching, set them back to active.",
        priority: "normal",
      },
    ],
    // Above the active directory, because the daily tick evaluates every
    // active tutor and a skip costs a slot exactly like a pause does. This
    // number is therefore NOT what protects the directory from a mass pause on
    // the first live run — the dry-run week is, and reading that week's traces
    // before switching this one off dry-run is the whole point of it. Hiding a
    // stretch of the directory is the only action in this set that costs money
    // directly.
    hourlyCeiling: 400,
  },
];

/**
 * Install the starter rules, as often as you like.
 *
 * `dryRun: true` is written here on every row rather than inherited from the
 * schema default. The plan requires these seven to log what they would do for
 * a week before they do it, and that promise must not depend on a default
 * somebody changes later or on seven rule definitions each remembering to say
 * so. One place, no exceptions: the console turns dry-run off per rule, after
 * the traces have been read.
 *
 * `enabled: true` for the same reason — a disabled dry-run rule writes no
 * trace at all, so there would be nothing to review at the end of the week.
 * Enabled plus dry-run is the combination that produces evidence without
 * consequences.
 *
 * Idempotent through the unique index on `name` and `skipDuplicates`, so the
 * decision is made by the database at insert time. A read of existing names
 * followed by a write of the rest would do the same thing in the common case
 * and double-insert when two deploys seed at once, which is exactly when
 * nobody is watching.
 *
 * One `createMany` per rule rather than one for all seven, because the count
 * is the only thing Prisma reports back and the caller needs to know WHICH
 * names were already there, not just how many. Seven statements, run once.
 *
 * Existing rules are skipped, never upserted. By the time this runs again an
 * operator may have turned dry-run off, raised a ceiling or added a condition,
 * and a redeploy that quietly reverted that would be worse than one that did
 * nothing. The flip side is that `name` is the natural key: a starter rule
 * renamed in the console will be re-created by the next seed.
 */
export async function seedStarterRules(): Promise<{ created: number; skipped: string[] }> {
  let created = 0;
  const skipped: string[] = [];

  for (const rule of STARTER_RULES) {
    const { count } = await prisma.automationRule.createMany({
      data: [
        {
          name: rule.name,
          // The Json columns hold `unknown` leaf values and action payloads,
          // which `InputJsonValue` cannot express; the shapes are guaranteed by
          // the types above and re-validated by `parseRule` on the way back
          // out. Same cast `run.ts` uses for a step trace.
          trigger: rule.trigger as unknown as Prisma.InputJsonValue,
          conditions: rule.conditions as unknown as Prisma.InputJsonValue,
          actions: rule.actions as unknown as Prisma.InputJsonValue,
          hourlyCeiling: rule.hourlyCeiling,
          enabled: true,
          dryRun: true,
        },
      ],
      skipDuplicates: true,
    });

    if (count === 1) created += 1;
    else skipped.push(rule.name);
  }

  return { created, skipped };
}

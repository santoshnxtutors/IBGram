/**
 * One pass over every scheduled rule: the clock the automation engine lacks.
 *
 * A `{ kind: "event" }` rule has a caller — the thing that happened calls
 * `fireEvent`. A `{ kind: "schedule" }` rule has none. Nothing in a
 * request/response application holds a clock, so something outside it has to
 * call this, and until something does, every scheduled rule sits enabled,
 * correct and completely inert.
 *
 * ## Why this is a library and not just the route handler
 *
 * It used to live inside `src/app/api/automation/tick/route.ts`, where a
 * `route.ts` may only export the HTTP verbs — so `tick` could not be imported
 * by anything, and the only way to run the engine was to have a web server up
 * and a secret in the caller's hands. That made the engine impossible to
 * exercise locally without a deploy, and the local check is exactly the one
 * worth having BEFORE a deploy.
 *
 * Now the route is auth plus one call, and the same function is reachable from
 * `scripts/automation/run-tick.ts`. A cron on the server can use either: the
 * HTTP endpoint, or the script, which needs no secret because being able to
 * run it already implies being on the box.
 *
 * Safe to call at any frequency. Every rule's interval is CLAIMED with an
 * atomic update before it is swept, so two overlapping ticks cannot both run
 * the same rule.
 *
 * The weekly digest rides the same tick, after the rules: it is the other
 * thing on the platform that has to happen on a clock rather than in answer to
 * a request. It keeps its own once-a-week bookkeeping in `sendWeeklyDigests`.
 */
import { automationKilled } from "@/lib/automation/kill-switch";
import { runRule } from "@/lib/automation/run";
import { parseRule, type ParsedRule, type SubjectType, type Trigger } from "@/lib/automation/types";
import { prisma } from "@/lib/db";
import { sweepDemoReminders, type ReminderSweepResult } from "@/lib/demos/sweep";
import { sendWeeklyDigests, type DigestPass } from "@/lib/notifications/digest";
import { jobDefinition, recordJobRun } from "@/lib/platform/jobs";
import { sweepClassReminders, type ClassReminderResult } from "@/lib/sessions/class-reminders";
import { escalateAbsentTutors } from "@/lib/studio/absent-tutor";
import { endOverdueStudioRooms } from "@/lib/studio/join";

/**
 * What one tick is allowed to cost.
 *
 * The caps on rules and subjects bound the row count, but what actually needs
 * bounding is TIME: each subject costs a kill-switch read, a ceiling count and
 * a run-row write, so 20 rules × 200 subjects is tens of thousands of queries
 * and the caps alone would still permit a tick that runs for an hour. The
 * deadline is the real guarantee; the caps keep a single enormous table from
 * being loaded into memory in one go.
 *
 * Everything a tick does not reach is named in its response rather than
 * dropped quietly — a scheduler that silently does nine tenths of its work is
 * indistinguishable from one that is working.
 */
const MAX_RULES_PER_TICK = 20;
const MAX_SUBJECTS_PER_RULE = 200;
const MAX_TICK_MS = 25_000;

/**
 * Clocked work that is not a rule. Each is bounded and idempotent on its own;
 * the functions live in `PLATFORM_JOBS`, so "run now" and the tick call the
 * same code.
 *
 * The first list enforces deadlines, safeguarding or monitoring, and runs even
 * with the kill switch on. The second sends, assigns or changes records, so the
 * switch stops it.
 */
// Staff alerts only tell staff about records that already exist, so the kill switch does not blind the office.
const ALWAYS_JOBS = ["student-alone", "platform-alerts", "rate-limit-cleanup", "thread-verify", "reconciliation", "staff-alerts", "fx-rates"];
const AUTOMATION_JOBS = [
  "lead-sla",
  "demo-leads",
  "work-giveback",
  "verification-flips",
  "quality-scores",
  "automation-waits",
  "condition-rules",
  "queued-email",
  "staff-digest",
  "review-requests",
  "licence-renewals",
  "review-reminders",
];

/** One job, recorded; its failure is logged and never stops the tick. */
function job<T>(key: string, run: () => Promise<T>): Promise<T | null> {
  return recordJobRun(key, run).catch((error: unknown) => {
    console.error(`[tick] ${key} failed:`, error);
    return null;
  });
}

async function runJobs(keys: readonly string[], now: Date): Promise<void> {
  for (const key of keys) {
    const run = jobDefinition(key)?.run;
    if (run) await job(key, () => run(now));
  }
}

/** What one rule's sweep did, as the response reports it. */
type RuleSummary = {
  ruleId: string;
  name: string;
  /** Subject rows this tick looked at. */
  considered: number;
  /** Rows whose conditions matched, so the actions were reached. */
  matched: number;
  /** Matched rows whose actions all completed (or were recorded, in a dry run). */
  ran: number;
  /** Rows whose conditions did not match. Not a failure. */
  skipped: number;
  /** Rows that did not complete: an action threw, or a safety rail stopped it. */
  failed: number;
  /** Anything an operator would otherwise have to infer from the counts. */
  notes: string[];
};

/** A due rule, with its trigger kept narrowed so the sweep can read it. */
type DueRule = {
  rule: ParsedRule;
  trigger: Extract<Trigger, { kind: "schedule" }>;
  lastRunAt: Date | null;
};

/**
 * One pass over every scheduled rule.
 */
export async function tick() {
  /**
   * Classrooms past their window are closed first, and before the kill switch:
   * it is a safeguarding bound on how long a tutor and a child can stay in a
   * private room, not an automation, and the switch must not turn it off. Its
   * failure is logged and never stops the rules.
   */
  await job("studio-rooms", () => endOverdueStudioRooms());
  // Same footing: a class with no tutor five minutes in is an ops alarm.
  await job("absent-tutors", () => escalateAbsentTutors());
  await runJobs(ALWAYS_JOBS, new Date());
  // Deadlines too: lapsed tutor deletions are erased, and old log rows go in
  // their nightly window (the sweep itself checks the hour).
  await job("tutor-purge", async () =>
    (await import("@/app/admin/system/deletions/sweep")).sweepLapsedTutorDeletions(new Date()),
  );
  await job("retention", async () => (await import("@/app/admin/_lib/retention")).sweepRetention(new Date()));

  /**
   * The kill switch is read once, before anything else, and before any rule is
   * even loaded.
   *
   * `runRule` checks it too, so a tick that skipped this check would still take
   * no action — but it would read every rule, load every subject table and
   * write a `killed` run row per row swept. The plan asks the switch to halt
   * everything "within one scheduler tick"; halting the WORK, not just the
   * actions, is what that has to mean, or throwing the switch during an
   * incident adds load to the database instead of removing it.
   *
   * A flip that lands mid-tick is caught the other way round: the first run
   * that comes back `killed` abandons the rest of the sweep.
   */
  if (await automationKilled()) {
    return {
      ok: true,
      killed: true,
      at: new Date().toISOString(),
      // The same keys a normal tick returns, so a caller parsing the response
      // does not have to special-case the halted shape.
      due: 0,
      rules: [] as RuleSummary[],
      dropped: ["The global automation kill switch is on; no rules were loaded or run, and no digests were sent, and no reminders."],
      digest: null as DigestPass | null,
      reminders: null as Reminders | null,
    };
  }

  // One clock for the whole tick. Two rules sweeping the same table must not
  // disagree about whether a lead is "older than 120 minutes", and the claim
  // below compares against this same instant.
  const now = new Date();
  const deadline = now.getTime() + MAX_TICK_MS;
  const dropped: string[] = [];

  /**
   * Demo and class reminders, before the rules so a slow rule sweep cannot
   * starve them of the deadline. Each is idempotent on its own (a stamp column
   * for demos, a Notification dedup key for classes), so a five-minute tick
   * reminds once. A failure is logged and never stops the rules.
   */
  const reminders: Reminders = {
    demos: await job("demo-reminders", () => sweepDemoReminders(now)),
    classes: await job("class-reminders", () => sweepClassReminders(now)),
  };

  const rows = await prisma.automationRule.findMany({
    where: { enabled: true },
    // Columns named, never the whole row: the house rule, and `parseRule` wants
    // exactly these eight. `lastRunAt` is the ninth because it is the schedule
    // clock, and it is the only field here the engine's contract does not carry.
    select: {
      id: true,
      name: true,
      trigger: true,
      conditions: true,
      actions: true,
      enabled: true,
      dryRun: true,
      hourlyCeiling: true,
      lastRunAt: true,
    },
  });

  const due: DueRule[] = [];

  for (const row of rows) {
    const rule = parseRule(row);

    if (!rule) {
      // Logged and stepped over, never thrown — the same choice `fireEvent`
      // makes. One row hand-edited in psql or half-written by a crashed save
      // must not stop the other nineteen rules from running on schedule.
      console.error(
        `[automation] rule ${row.id} ("${row.name}") has an unreadable trigger, conditions or actions; the scheduler skipped it.`,
      );
      continue;
    }

    // Kept in a local so the narrowing survives being stored: `rule.trigger` is
    // a union again the moment it is read back off the object.
    const trigger = rule.trigger;
    if (trigger.kind !== "schedule") continue;

    /**
     * Due-ness is computed from `lastRunAt` and nothing else.
     *
     * No module-level timer, no in-memory "last tick" map. A Next route handler
     * can be a cold process, two processes behind a load balancer, or restarted
     * mid-interval, and every one of those loses state only one process held —
     * which shows up as a daily rule that mails twice some days and not at all
     * on others. The row is the one clock every caller shares.
     */
    const elapsed =
      row.lastRunAt === null ||
      now.getTime() - row.lastRunAt.getTime() >= trigger.everyMinutes * 60_000;
    if (!elapsed) continue;

    due.push({ rule, trigger, lastRunAt: row.lastRunAt });
  }

  // Longest-waiting first, so when the cap bites it is always the rule that has
  // gone without a tick for the longest that gets the slot. Any fixed order —
  // creation date, name — lets a frequent rule hold the front of the queue and
  // starve a daily one indefinitely.
  due.sort((a, b) => (a.lastRunAt?.getTime() ?? 0) - (b.lastRunAt?.getTime() ?? 0));

  const batch = due.slice(0, MAX_RULES_PER_TICK);
  if (due.length > batch.length) {
    dropped.push(
      `${due.length - batch.length} due rule(s) were left for the next tick (cap ${MAX_RULES_PER_TICK}): ${due
        .slice(batch.length)
        .map((entry) => entry.rule.name)
        .join(", ")}.`,
    );
  }

  const rules: RuleSummary[] = [];
  let killedMidTick = false;

  for (let index = 0; index < batch.length; index += 1) {
    const { rule, trigger } = batch[index];

    if (killedMidTick || Date.now() > deadline) {
      dropped.push(
        `${killedMidTick ? "The kill switch was thrown mid-tick" : `The tick ran out of its ${MAX_TICK_MS / 1000}s budget`}, with ${batch.length - index} rule(s) still to go: ${batch
          .slice(index)
          .map((entry) => entry.rule.name)
          .join(", ")}.`,
      );
      break;
    }

    const summary: RuleSummary = {
      ruleId: rule.id,
      name: rule.name,
      considered: 0,
      matched: 0,
      ran: 0,
      skipped: 0,
      failed: 0,
      notes: [],
    };

    /**
     * Claim the interval, then sweep it.
     *
     * Overlapping ticks are the normal case, not the exceptional one: a cron
     * firing every minute while a tick takes ninety seconds produces one every
     * time. Reading `lastRunAt` above and writing it back after the sweep would
     * be a race with a window the whole sweep wide — both ticks read the same
     * stale timestamp, both decide the rule is due, both mail the same family.
     *
     * So the due-ness test is REPEATED here, inside the WHERE of the update.
     * Postgres re-evaluates it while holding the row lock, which makes the read
     * and the write one atomic compare-and-set: of two concurrent ticks exactly
     * one gets `count: 1`, and the other gets `0` and moves on. That is the
     * same shape the lead SLA sweep uses to guarantee it cannot escalate a lead
     * twice, and it is the only guard here that does not depend on timing.
     *
     * `enabled` is re-checked for a second reason: another rule's ceiling trip,
     * or an operator in the console, may have disabled this one since the read.
     *
     * The claim is taken BEFORE the sweep, not after, so a tick that dies
     * halfway through skips this rule's interval rather than repeating it. That
     * is the right way round for these rules specifically — they send email and
     * raise urgent pages, and the starter set uses time windows ("older than
     * 120 but newer than 180 minutes") as its only idempotence guard, so a
     * second run inside the same window is a duplicate message to a parent. A
     * missed interval is a late message; a repeated one is an embarrassing one.
     *
     * It also matters for dry runs in particular. `runRule` does not touch
     * `lastRunAt` when `dryRun` is on, so this update is the ONLY thing
     * advancing the clock for the seven starter rules — claiming only for live
     * rules would have every dry-run schedule firing on every single tick and
     * burying the dry-run week's evidence in noise.
     */
    const dueBefore = new Date(now.getTime() - trigger.everyMinutes * 60_000);
    const claim = await prisma.automationRule.updateMany({
      where: {
        id: rule.id,
        enabled: true,
        OR: [{ lastRunAt: null }, { lastRunAt: { lte: dueBefore } }],
      },
      data: { lastRunAt: now },
    });

    if (claim.count === 0) {
      summary.notes.push(
        "Another tick claimed this interval first, or the rule was disabled after it was loaded. Nothing was swept.",
      );
      rules.push(summary);
      continue;
    }

    /**
     * The candidate rows, newest first, with no `where` and no `select`.
     *
     * No `where`, because the filtering is `evaluate`'s job: translating the
     * and/or tree into SQL would be a second implementation of the condition
     * language, free to disagree with the real one about what a rule means.
     * That includes the obvious-looking filters — soft deletes, closed leads —
     * which the starter rules already state as conditions of their own.
     *
     * No `select`, because conditions name arbitrary columns and an allow-list
     * here would be a third place to keep in step with the rule builder. Safe
     * to do here and nowhere else in this codebase: every subject type is a
     * record table, and none of them is `User` or `StaffMember`, so no row this
     * query returns carries a password hash.
     *
     * `createdAt: "desc"` because every schedule rule is a time window measured
     * from a row's own timestamps, so its candidates sit at the head of a
     * newest-first list. The ceiling: a rule aimed at rows older than the cap
     * reaches will never see them. The fix for that is a narrower rule or a
     * larger cap on a smaller table — not a longer tick, which is how a
     * scheduler stops finishing.
     */
    const found = await subjectRows(trigger.subject).findMany({
      // One more than the cap, so truncation can be reported without paying for
      // a separate COUNT on every table on every tick.
      take: MAX_SUBJECTS_PER_RULE + 1,
      orderBy: { createdAt: "desc" },
    });

    const subjects = found.slice(0, MAX_SUBJECTS_PER_RULE);
    summary.considered = subjects.length;

    if (found.length > subjects.length) {
      const note = `More than ${MAX_SUBJECTS_PER_RULE} ${trigger.subject} rows exist; this tick looked at the newest ${MAX_SUBJECTS_PER_RULE}.`;
      summary.notes.push(note);

      /**
       * Recorded where somebody will actually see it.
       *
       * `summary.notes` goes into the HTTP response and nowhere else — read by
       * whatever cron called this, which is to say by nobody. The console
       * shows `AutomationRun` rows, so a truncated sweep was invisible there:
       * 400 unverified tutors meant the oldest 200 were never nudged, ever,
       * while the campaigns page promised it emails everybody who matches and
       * no surface contradicted it.
       *
       * Written as its own run row rather than folded into a subject's run,
       * because the truncation is a fact about the SWEEP, not about any one
       * record — and attaching it to whichever row happened to be last would
       * be a lie about that row.
       */
      await prisma.automationRun
        .create({
          data: {
            ruleId: rule.id,
            subjectType: trigger.subject,
            subjectId: null,
            status: "skipped",
            dryRun: rule.dryRun,
            steps: [
              {
                index: 0,
                action: "wait",
                status: "skipped",
                detail: note + ` ${found.length - subjects.length}+ older row(s) were not considered.`,
              },
            ],
            error: null,
            finishedAt: new Date(),
          },
        })
        // Best-effort: failing to record the truncation must not abort a tick
        // that is otherwise doing useful work.
        .catch(() => undefined);
    }

    for (let seen = 0; seen < subjects.length; seen += 1) {
      if (Date.now() > deadline) {
        summary.notes.push(
          `The tick ran out of time after ${seen} of ${subjects.length} rows; the rest were not swept.`,
        );
        summary.considered = seen;
        break;
      }

      const subject = subjects[seen];
      const result = await runRule(rule, {
        ruleId: rule.id,
        subjectType: trigger.subject,
        subjectId: typeof subject.id === "string" ? subject.id : null,
        subject,
        dryRun: rule.dryRun,
        // Zero: the scheduler starts a chain, it is never inside one. The hop
        // guard counts from `parentRunId`, which a swept row does not have.
        hop: 0,
        parentRunId: null,
        now,
      });

      // `skipped` means the conditions did not match, which is the ordinary
      // outcome for most rows and not a failure. `ok` and `failed` are the two
      // outcomes that got as far as the actions, so they are the matched ones.
      // `ceiling`, `looped` and `killed` are rails that fired BEFORE the
      // conditions were evaluated, so they are neither matched nor skipped —
      // they are counted as failures, and each one leaves a note saying which
      // rail it was, because the count alone would read as a broken action.
      if (result.status === "skipped") {
        summary.skipped += 1;
        continue;
      }
      if (result.status === "ok") {
        summary.matched += 1;
        summary.ran += 1;
        continue;
      }
      if (result.status === "failed") {
        summary.matched += 1;
        summary.failed += 1;
        continue;
      }

      summary.failed += 1;

      if (result.status === "ceiling") {
        // Every remaining row would hit the same ceiling, and in a live run the
        // rule has just been disabled anyway. Carrying on would write a hundred
        // identical `ceiling` rows into the run log and bury the first one.
        summary.notes.push(
          `This rule crossed its hourly ceiling at row ${seen + 1} of ${subjects.length}; the rest were not swept.`,
        );
        summary.considered = seen + 1;
        break;
      }

      if (result.status === "killed") {
        // The switch was thrown while this tick was running. Stop here and stop
        // the outer loop too: that is the second half of the "halts everything
        // within one tick" promise, the half the check at the top cannot make.
        killedMidTick = true;
        summary.notes.push("The kill switch was thrown mid-sweep; this rule stopped here.");
        summary.considered = seen + 1;
        break;
      }

      summary.notes.push(`A row ended as "${result.status}": ${result.error ?? "no reason recorded"}.`);
    }

    rules.push(summary);
  }

  // Inside the same deadline, so a slow Monday batch cannot stretch a tick;
  // whoever it does not reach is still due on the next one. A switch thrown
  // mid-tick halts this too — it is bulk email, the first thing an incident
  // wants stopped.
  const digest = killedMidTick ? null : await job("weekly-digest", () => sendWeeklyDigests({ now, deadline }));

  // After the rules, so a slow job cannot eat the rule sweep's time budget.
  if (!killedMidTick) await runJobs(AUTOMATION_JOBS, now);

  return { ok: true, killed: killedMidTick, at: now.toISOString(), due: due.length, rules, dropped, digest, reminders };
}

type Reminders = { demos: ReminderSweepResult | null; classes: ClassReminderResult | null };

/* -------------------------------------------------------------------------- */
/* Subject access                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The one method the sweep calls on a subject's table.
 *
 * The cast is the same one `actions.ts` makes, for the same reason: a union of
 * seven Prisma delegates has no callable `findMany`, because each member's
 * argument type is different and TypeScript resolves the union's method to
 * `never`. That module's equivalent type is private to it and declares only the
 * two methods it needs, so this declares the one method this file needs rather
 * than widening a type in a module somebody else owns.
 */
type SubjectRows = {
  findMany(args: {
    take: number;
    orderBy: { createdAt: "desc" };
  }): Promise<Array<Record<string, unknown>>>;
};

function subjectRows(type: SubjectType): SubjectRows {
  // A switch rather than a lookup object, so a test that mocks one model does
  // not have to define all seven.
  switch (type) {
    case "Lead":
      return prisma.lead as unknown as SubjectRows;
    case "Tutor":
      return prisma.tutor as unknown as SubjectRows;
    case "StudentProfile":
      return prisma.studentProfile as unknown as SubjectRows;
    case "Payment":
      return prisma.payment as unknown as SubjectRows;
    case "TuitionPackage":
      return prisma.tuitionPackage as unknown as SubjectRows;
    case "DemoBooking":
      return prisma.demoBooking as unknown as SubjectRows;
    case "WorkItem":
      return prisma.workItem as unknown as SubjectRows;
  }
}

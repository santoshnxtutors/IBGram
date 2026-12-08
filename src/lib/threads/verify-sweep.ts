/**
 * The §5.4 verifier, nightly, on the server.
 *
 * The migration's gate is "verify.ts clean for seven consecutive days of real
 * traffic", and nothing ran it: CI has no database, and a script nobody
 * schedules is a gate nobody passes. This runs the same queries
 * (`./verify.ts`) once per IST night from the automation tick, and writes each
 * night's result to the audit log, where `/admin/logs/audit/?q=threads.verify`
 * lists them one row a night:
 *
 *   threads.verify.clean    ThreadMigration · 2026-12-09
 *   threads.verify.drift    ThreadMigration · 2026-12-10
 *
 * Leads and owners are notified of drift (urgent), of a night that could not
 * be verified, and of the seventh clean night in a row, which is the night
 * reads may move to `Thread` (RUNBOOK step 4). Clean nights in between are a
 * row each and no notice.
 *
 * Safe every five minutes: before 02:00 IST it does nothing at all, and once
 * tonight's row exists it costs one indexed read. Never throws.
 */
import { prisma } from "@/lib/db";
import { escalationRecipients, raiseNotification, type NotificationDraft } from "@/lib/notify";

import { threadsReadFlagSet, threadsTableReady } from "./dual-write";
import { runThreadVerify, type VerifyReport } from "./verify";

/** IST has no daylight saving, so a fixed offset is exact. */
const IST_OFFSET_MS = 330 * 60_000;
/** The first tick at or after 02:00 IST runs the night's check: the quietest hour. */
const RUN_FROM_IST_HOUR = 2;
/** RUNBOOK step 3's bar before reads may move. */
export const CLEAN_NIGHTS_REQUIRED = 7;

export const VERIFY_ENTITY = "ThreadMigration";
export const VERIFY_ACTIONS = {
  clean: "threads.verify.clean",
  drift: "threads.verify.drift",
  failed: "threads.verify.failed",
} as const;
type Outcome = keyof typeof VERIFY_ACTIONS;

const HREF = "/admin/logs/audit/?q=threads.verify";
/** Enough history for any streak worth reporting, bounded. */
const HISTORY_ROWS = 40;

export type ThreadVerifySweepResult = {
  /** The IST date this run belongs to, e.g. "2026-12-09". */
  night: string;
  outcome: Outcome | null;
  problems: number;
  /** Clean nights in a row ending tonight, counting tonight. */
  cleanStreak: number;
  skipped?: string;
  error?: string;
};

/** The IST night a moment belongs to, and whether tonight's run is due yet. */
export function verifyNight(now: Date): { night: string; due: boolean } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return { night: ist.toISOString().slice(0, 10), due: ist.getUTCHours() >= RUN_FROM_IST_HOUR };
}

function nightBefore(night: string): string {
  const day = new Date(`${night}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/**
 * Clean nights in a row, ending at `tonight`.
 *
 * A night with no row was never verified (the box was down, the table was
 * missing), so it breaks the run exactly as drift does: "seven consecutive
 * days" means seven checks that happened, not seven days nobody looked. A night
 * with two rows is clean only if both are.
 */
export function cleanNightStreak(rows: ReadonlyArray<{ night: string; clean: boolean }>, tonight: string): number {
  const nights = new Map<string, boolean>();
  for (const row of rows) nights.set(row.night, (nights.get(row.night) ?? true) && row.clean);
  let streak = 0;
  for (let night = tonight; nights.get(night) === true; night = nightBefore(night)) streak += 1;
  return streak;
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : "The verifier failed.").slice(0, 500);
}

type Notice = Pick<NotificationDraft, "title" | "body" | "priority">;

function noticeFor(outcome: Outcome, night: string, report: VerifyReport | null, failure: string | null, streak: number): Notice | null {
  if (outcome === "drift" && report) {
    return {
      priority: "urgent",
      title: `Thread verify found drift (${night})`,
      body:
        `${report.verdict} The clean-night count is back to zero. ` +
        `First problem: ${report.problems[0] ?? "see the audit row"}. ` +
        "Run scripts/threads/verify.ts for every row.",
    };
  }
  if (outcome === "failed") {
    return {
      priority: "normal",
      title: `Thread verify could not run (${night})`,
      body: `${failure ?? "The verifier failed."} Tonight does not count as clean; it runs again tomorrow night.`,
    };
  }
  // Once, on the night the bar is met, and only while reads have not moved yet.
  if (outcome === "clean" && streak === CLEAN_NIGHTS_REQUIRED && !threadsReadFlagSet()) {
    return {
      priority: "normal",
      title: `${CLEAN_NIGHTS_REQUIRED} clean nights: message reads can move to Thread`,
      body:
        "Thread has matched Conversation every night for a week. RUNBOOK step 4 " +
        "(database/migrations/phase7/RUNBOOK.md): set the GitHub repository variable " +
        "THREADS_READ_SOURCE to thread and run the deploy workflow.",
    };
  }
  return null;
}

/**
 * ponytail: no claim row. A verify that outlasts the 5-minute tick lets the
 * next tick run it again, which costs one more read-only pass and a second row
 * for the night; `cleanNightStreak` and the notification's natural key both
 * absorb that. Add a claim if the verify ever takes minutes.
 */
export async function sweepThreadVerify(now: Date = new Date()): Promise<ThreadVerifySweepResult> {
  const { night, due } = verifyNight(now);
  const result: ThreadVerifySweepResult = { night, outcome: null, problems: 0, cleanStreak: 0 };
  if (!due) return { ...result, skipped: `Runs from ${RUN_FROM_IST_HOUR}:00 IST.` };

  try {
    const history = await prisma.auditLog.findMany({
      where: { entityType: VERIFY_ENTITY, action: { in: Object.values(VERIFY_ACTIONS) } },
      orderBy: { createdAt: "desc" },
      take: HISTORY_ROWS,
      select: { action: true, entityId: true },
    });
    if (history.some((row) => row.entityId === night)) return { ...result, skipped: "Already verified tonight." };
    if (!(await threadsTableReady())) {
      return { ...result, skipped: "The Thread table does not exist here, so there is nothing to verify." };
    }

    let report: VerifyReport | null = null;
    let failure: string | null = null;
    try {
      report = await runThreadVerify();
    } catch (error) {
      failure = describe(error);
    }
    const outcome: Outcome = report ? (report.ok ? "clean" : "drift") : "failed";

    result.outcome = outcome;
    result.problems = report?.problems.length ?? 0;
    result.cleanStreak = cleanNightStreak(
      [
        ...history.map((row) => ({ night: row.entityId ?? "", clean: row.action === VERIFY_ACTIONS.clean })),
        { night, clean: outcome === "clean" },
      ],
      night,
    );

    const readsFrom = threadsReadFlagSet() ? "thread" : "conversation";
    await prisma.auditLog.create({
      data: {
        actorId: null,
        action: VERIFY_ACTIONS[outcome],
        entityType: VERIFY_ENTITY,
        entityId: night,
        metadata: report
          ? {
              verdict: report.verdict,
              counts: report.counts,
              problemCount: report.problems.length,
              problems: report.problems.slice(0, 50),
              elapsedSeconds: report.elapsedSeconds,
              cleanStreak: result.cleanStreak,
              readsFrom,
            }
          : { error: failure, cleanStreak: result.cleanStreak, readsFrom },
      },
    });

    const notice = noticeFor(outcome, night, report, failure, result.cleanStreak);
    if (notice) {
      const raised = await raiseNotification(
        { ...notice, kind: VERIFY_ACTIONS[outcome], href: HREF, subjectType: VERIFY_ENTITY, subjectId: night },
        await escalationRecipients(null),
      );
      if (raised.error) result.error = raised.error;
    }
  } catch (error) {
    result.error = describe(error);
  }

  if (result.error) console.error("[threads-verify]", result.error);
  return result;
}

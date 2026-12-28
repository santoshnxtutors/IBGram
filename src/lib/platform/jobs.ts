import "server-only";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

/**
 * The jobs the tick runs on a clock, and the record of each run.
 *
 * `recordJobRun` wraps one job call: it skips the call when an owner has
 * paused a pausable job, and otherwise runs it and writes how it went to the
 * job's `PlatformJob` row. It is a transparent wrapper — the job's own result
 * comes back, the job's own error is rethrown — and its bookkeeping never
 * throws: a tick must not lose a reminder sweep because the row that times it
 * could not be written. Before migration 091 it simply runs the job.
 *
 * The tick is pm2's `ibgram-tick` cron, every five minutes, so "next run" for
 * every job below is the next five-minute boundary.
 */

export const TICK_MINUTES = 5;

export type PlatformJobDefinition = {
  key: string;
  label: string;
  detail: string;
  /** Where the work this job does is managed. */
  href: string | null;
  /**
   * Skipping passes harms nobody and loses nothing irrecoverable. Jobs that
   * enforce a deadline (erasure), close a resource (Studio rooms), escalate
   * (absent tutors), or watch the box (alerts) are not.
   */
  pausable: boolean;
  /** Idempotent and claim-guarded, so running it early cannot double anything. Null when not offered. */
  run: ((now: Date) => Promise<unknown>) | null;
};

export const PLATFORM_JOBS: readonly PlatformJobDefinition[] = [
  {
    key: "studio-rooms",
    label: "Close overdue Studio rooms",
    detail: "Ends rooms that are past their scheduled end, so they stop holding LiveKit capacity.",
    href: "/admin/studio",
    pausable: false,
    run: async (now) => (await import("@/lib/studio/join")).endOverdueStudioRooms(now),
  },
  {
    key: "absent-tutors",
    label: "Escalate absent tutors",
    detail: "Raises a desk notice when a tutor has not joined a class that has started.",
    href: "/admin/sessions",
    pausable: false,
    run: async (now) => (await import("@/lib/studio/absent-tutor")).escalateAbsentTutors(now),
  },
  {
    key: "demo-reminders",
    label: "Demo reminders",
    detail: "Sends the 24-hour and 1-hour reminders for booked demos. Each booking is stamped, so a reminder goes once.",
    href: "/admin/demo-bookings",
    pausable: true,
    run: async (now) => (await import("@/lib/demos/sweep")).sweepDemoReminders(now),
  },
  {
    key: "licence-renewals",
    label: "Team licence renewals",
    detail: "Emails a licence owner once, 14 days before the licence ends, and once when it has ended. Each licence is stamped, so it goes once a period.",
    href: "/admin/resources/licences",
    pausable: true,
    run: async (now) => (await import("@/lib/resources/licence-reminders")).sweepLicenceRenewals(now),
  },
  {
    key: "review-reminders",
    label: "Course review reminders",
    detail: "Tells a student when questions or topics they saved in a course are due for review: one in-app notice per course per day, no email.",
    href: "/admin/resources",
    pausable: true,
    run: async (now) => (await import("@/lib/resources/review-reminders")).sweepReviewReminders(now),
  },
  {
    key: "class-reminders",
    label: "Class reminders",
    detail: "Reminds students and tutors of upcoming classes. The notification row is the once-only guard.",
    href: "/admin/sessions",
    pausable: true,
    run: async (now) => (await import("@/lib/sessions/class-reminders")).sweepClassReminders(now),
  },
  {
    key: "package-expiry",
    label: "Expire overdue packages",
    detail: "Flips active packages past their expiry date to expired and dispatches package.expired.",
    href: "/admin/packages",
    pausable: true,
    run: async (now) => (await import("@/lib/packages/expired-sweep")).sweepExpiredPackages(now),
  },
  {
    key: "unanswered-messages",
    label: "Unanswered message escalation",
    detail: "Dispatches message.unanswered_24h and message.unanswered_48h for conversations where a student is waiting.",
    href: "/admin/conversations",
    pausable: true,
    run: async (now) => (await import("@/lib/chat/unanswered-sweep")).sweepUnansweredMessages(now),
  },
  {
    key: "package-expiry",
    label: "Expire overdue packages",
    detail: "Flips active packages past their expiry date to expired and dispatches package.expired.",
    href: "/admin/packages",
    pausable: true,
    run: async (now) => (await import("@/lib/packages/expired-sweep")).sweepExpiredPackages(now),
  },
  {
    key: "automation-rules",
    label: "Scheduled automation rules",
    detail: "Sweeps every enabled schedule rule. It has its own kill switch on the rules page.",
    href: "/admin/rules",
    pausable: false,
    run: null,
  },
  {
    key: "weekly-digest",
    label: "Weekly digest",
    detail: "Sends each person's weekly summary once a week; most passes find nobody due.",
    href: "/admin/system/notifications",
    pausable: true,
    run: null,
  },
  {
    key: "scheduled-reports",
    label: "Scheduled reports",
    detail: "Emails saved reports that are due. Each report is claimed before it is sent.",
    href: "/admin/system/reports",
    pausable: true,
    run: async (now) => (await import("@/app/admin/_lib/report-sender")).sendDueReports(now),
  },
  {
    key: "monthly-invoices",
    label: "Monthly invoice email",
    detail: "On the 1st, emails last month's paid invoices as PDFs to the addresses saved on the payments desk. Claimed before it sends, so a month goes once.",
    href: "/admin/payments",
    pausable: true,
    run: async (now) => (await import("@/app/admin/_lib/invoice-mail")).sendMonthlyInvoices(now),
  },
  {
    key: "account-deletions",
    label: "Account erasure",
    detail: "Erases accounts whose deletion window has ended. A legal deadline, so it is never paused or run early.",
    href: "/admin/system/deletions",
    pausable: false,
    run: null,
  },
  {
    key: "platform-alerts",
    label: "Platform alerts",
    detail: "Checks Postgres, pm2, nginx, SES, disk, TLS, deploys, webhooks and the email queue.",
    href: "/admin/platform/#alerts",
    pausable: false,
    run: async (now) => (await import("./alerts")).sweepPlatformAlerts(now),
  },
  {
    key: "fx-rates",
    label: "Exchange rates",
    detail: "Loads today's exchange rates once a day. The plan checkout charges in the buyer's chosen currency at these rates.",
    href: null,
    pausable: true,
    run: async (now) => (await import("@/lib/money/fx-refresh")).refreshFxRates(now),
  },
  {
    key: "retention",
    label: "Log retention",
    detail: "Deletes log rows older than the retention policy, in small chunks, once a day.",
    href: "/admin/system/retention",
    pausable: true,
    // Forced: run-now is outside the nightly window by definition.
    run: async (now) => (await import("@/app/admin/_lib/retention")).sweepRetention(now, { force: true }),
  },
  {
    key: "student-alone",
    label: "Student alone in a Studio room",
    detail: "Raises a desk notice when a tutor leaves and the student stays. A safeguarding check, so it is never paused.",
    href: "/admin/studio",
    pausable: false,
    run: async (now) => (await import("@/lib/studio/student-alone")).sweepStudentAlone(now),
  },
  {
    key: "tutor-purge",
    label: "Erase lapsed tutor deletions",
    detail: "Erases tutors whose 30-day restore window has ended. A deadline, so it is never paused or run early.",
    href: "/admin/system/deletions",
    pausable: false,
    run: null,
  },
  {
    key: "rate-limit-cleanup",
    label: "Rate limit clean-up",
    detail: "Deletes rate-limit counters whose window has lapsed.",
    href: "/admin/platform",
    pausable: true,
    run: async (now) => (await import("@/lib/rate-limit-shared")).sweepRateLimits(now),
  },
  {
    key: "thread-verify",
    label: "Nightly message verify",
    detail: "Checks once a night that the old and new message stores agree.",
    href: "/admin/conversations",
    pausable: true,
    run: async (now) => (await import("@/lib/threads/verify-sweep")).sweepThreadVerify(now),
  },
  {
    key: "reconciliation",
    label: "Razorpay reconciliation",
    detail: "Pulls settlements once a day and queues mismatches.",
    href: "/admin/reconciliation",
    pausable: true,
    run: async (now) => (await import("@/app/admin/reconciliation/sweep")).sweepReconciliation(now),
  },
  {
    key: "lead-sla",
    label: "Lead SLA breaches",
    detail: "Stamps overdue leads, notifies and escalates.",
    href: "/admin/demand",
    pausable: true,
    run: async (now) => (await import("@/lib/leads/breach")).sweepBreaches(now),
  },
  {
    key: "work-giveback",
    label: "Give back handed-over work",
    detail: "Returns work moved to someone else for seven days.",
    href: "/admin/work",
    pausable: true,
    run: async (now) => (await import("@/lib/work/giveback")).runGiveBack(now),
  },
  {
    key: "demo-leads",
    label: "Demo requests without a lead",
    detail: "Creates a lead for any recent demo request that has none.",
    href: "/admin/leads",
    pausable: true,
    run: async (now) => (await import("@/lib/leads/demo-intake")).sweepDemoRequestLeads(now),
  },
  {
    key: "verification-flips",
    label: "Tutor verification",
    detail: "Marks tutors verified once all nine requirements are complete.",
    href: "/admin/tutors",
    pausable: true,
    run: async (now) => (await import("@/app/admin/_lib/verification")).sweepVerificationFlips(now),
  },
  {
    key: "quality-scores",
    label: "Tutor quality scores",
    detail: "Scores unscored and stale tutors, a few per pass.",
    href: "/admin/quality",
    pausable: true,
    run: async (now) => (await import("@/lib/quality/sweep")).sweepQualityScores(now),
  },
  {
    key: "automation-waits",
    label: "Delayed rule steps",
    detail: "Resumes rule actions that were waiting.",
    href: "/admin/rules",
    pausable: true,
    run: async (now) => (await import("@/lib/automation/sweeps")).sweepAutomationWaits(now),
  },
  {
    key: "condition-rules",
    label: "Condition rules",
    detail: "Fires rules when a record starts matching.",
    href: "/admin/rules",
    pausable: true,
    run: async (now) => (await import("@/lib/automation/sweeps")).sweepConditionRules(now),
  },
  {
    key: "queued-email",
    label: "Queued email",
    detail: "Sends mail held back by the hourly cap.",
    href: "/admin/system/notifications",
    pausable: true,
    run: async (now) => (await import("@/lib/notifications/send")).drainQueuedEmails(now),
  },
  {
    key: "staff-digest",
    label: "Staff digest",
    detail: "Emails staff their unread notices once a week.",
    href: "/admin/system/notifications",
    pausable: true,
    run: async (now) => (await import("@/lib/notifications/digest")).sweepStaffDigest(now),
  },
  {
    key: "staff-alerts",
    label: "Staff alerts",
    detail: "Puts new enquiries, signups, job applications, demo bookings and payments in the bell of the staff who handle them.",
    href: "/admin/inbox",
    pausable: true,
    run: async (now) => (await import("@/lib/notify/staff-alerts")).sweepStaffAlerts(now),
  },
  {
    key: "review-requests",
    label: "Review requests",
    detail: "Asks students for a review after completed lessons, once per tutor.",
    href: "/admin/reviews",
    pausable: true,
    run: async (now) => (await import("@/lib/reviews/requests")).sweepReviewRequests(now),
  },
];

export function jobDefinition(key: string): PlatformJobDefinition | null {
  return PLATFORM_JOBS.find((job) => job.key === key) ?? null;
}

/** The next five-minute boundary after `now`: when pm2's cron next fires the tick. */
export function nextTickAt(now: Date): Date {
  const step = TICK_MINUTES * 60_000;
  return new Date(Math.floor(now.getTime() / step) * step + step);
}

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}

/** A one-line summary of what a job returned, for the console. */
export function summariseResult(result: unknown): string | null {
  if (result == null) return null;
  if (typeof result === "number" || typeof result === "string" || typeof result === "boolean") {
    return String(result).slice(0, 300);
  }
  try {
    const text = JSON.stringify(result, (_key, value: unknown) => (Array.isArray(value) ? value.length : value));
    return text.length > 300 ? `${text.slice(0, 299)}…` : text;
  } catch {
    return null;
  }
}

async function write(
  key: string,
  run: { startedAt: Date; finishedAt: Date; ok: boolean; error: string | null; summary: string | null },
): Promise<void> {
  const fields = {
    lastStartedAt: run.startedAt,
    lastFinishedAt: run.finishedAt,
    lastDurationMs: Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime()),
    lastStatus: run.ok ? "ok" : "failed",
    lastError: run.error,
    lastSummary: run.summary,
  };
  try {
    await prisma.platformJob.upsert({
      where: { key },
      create: { key, ...fields, runCount: 1, failCount: run.ok ? 0 : 1 },
      update: { ...fields, runCount: { increment: 1 }, ...(run.ok ? {} : { failCount: { increment: 1 } }) },
      select: { key: true },
    });
  } catch (error) {
    // Two first runs racing on the create lose one row's bookkeeping, never the job.
    console.error(`[platform-jobs] could not record ${key}:`, message(error));
  }
}

/**
 * Run one scheduled job and record the run. Returns the job's result, or null
 * when the job is paused. Rethrows the job's own failure after recording it.
 */
export async function recordJobRun<T>(key: string, run: () => Promise<T>): Promise<T | null> {
  if (!(await tableReady("PlatformJob"))) return run();

  const definition = jobDefinition(key);
  if (definition?.pausable) {
    try {
      const row = await prisma.platformJob.findUnique({ where: { key }, select: { paused: true } });
      if (row?.paused) return null;
    } catch (error) {
      // Could not read the pause flag: run, as before there was one.
      console.error(`[platform-jobs] could not read the pause flag for ${key}:`, message(error));
    }
  }

  const startedAt = new Date();
  try {
    const result = await run();
    await write(key, { startedAt, finishedAt: new Date(), ok: true, error: null, summary: summariseResult(result) });
    return result;
  } catch (error) {
    await write(key, { startedAt, finishedAt: new Date(), ok: false, error: message(error), summary: null });
    throw error;
  }
}

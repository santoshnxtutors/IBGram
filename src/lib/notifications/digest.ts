import "server-only";

import { prisma } from "@/lib/db";
import { DEFAULT_TIMEZONE, fromZone, safeZone } from "@/lib/sessions/timezone";
import { loadStudentWeek, STUDENT_DIGEST_KEY, studentDigestEmail, studentDigestLines } from "@/lib/student/digest";
import { isMissingSchema } from "@/lib/student/payments";
import { startOfLocalWeek } from "@/lib/student/timezone";
import { loadTutorWeek, TUTOR_DIGEST_KEY, tutorDigestEmail, tutorDigestLines } from "@/lib/tutor/digest";

import { SENT_STATUSES, sendGuardedEmail } from "./send";
import { loadTemplate, renderTemplate, type TemplateBody, type TemplateVariables } from "./templates";
import { GLOBAL_HOURLY } from "./types";

/**
 * The weekly digest: one email a week to every student and tutor who chose
 * the "digest" channel for anything in their notification settings.
 *
 * Opt-in by construction. The recipient query requires a
 * `NotificationPreference` row with "digest" in its channels, so a person who
 * never chose it is never loaded, let alone emailed. A rule's channels do not
 * count: the rule is the platform's default, and only the person can ask for a
 * weekly email.
 *
 * Called from the automation tick (`src/lib/automation/tick.ts`) every few
 * minutes, and idempotent across them: a person is tried at most once per
 * week, keyed on the `OutboundMessage` row `sendGuardedEmail` writes BEFORE it
 * sends. So the first ticks after Monday 00:00 IST work through the list
 * within their time budget, and every later tick that week finds nobody due.
 *
 * It does not replay the week's notifications. Choosing the digest for an
 * event puts the person on this list; the email itself is their week, read
 * from their class rows by the two composers.
 */

const STUDENT_DASHBOARD = "/student";
const TUTOR_DASHBOARD = "/tutor";
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

/** Not in the event catalogue, so `guard` treats it as what it is: non-transactional mail. */
const DIGEST_EVENT = "digest.weekly";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/**
 * The digest stops at half the global hourly cap.
 *
 * That cap applies to transactional mail too, and crossing it queues every
 * email after it — receipts and password resets included. A Monday batch must
 * never be the thing that spends it, so it leaves the second half to everything
 * else and carries on next tick.
 */
const DIGEST_HOURLY_HEADROOM = GLOBAL_HOURLY / 2;

/**
 * One pass at a time, held in a `SiteSetting` row.
 *
 * Two schedulers (the HTTP cron and the script cron are both documented) can
 * start in the same second, load the same "not sent yet" list, and walk it in
 * the same order — every person twice. The claim is a compare-and-set on the
 * row's `updatedAt`, the same shape as the rules' `lastRunAt` claim. Shorter
 * than the five-minute cron so consecutive ticks both get it, longer than a
 * tick's budget so overlapping ones do not.
 */
const LEASE_KEY = "notifications.digest.lease";
const LEASE_MS = 4 * 60_000;

export type DigestWindow = {
  /** Monday 00:00 in the platform's zone. A digest tried since then is this week's. */
  weekStart: Date;
  /** "Last week" is [lastWeekStart, weekStart). */
  lastWeekStart: Date;
  now: Date;
  /** "The week ahead" is [now, aheadEnd). */
  aheadEnd: Date;
};

export function digestWindow(now: Date): DigestWindow {
  // Midnight exists in Asia/Kolkata every day — it has had no DST since 1945 —
  // so `fromZone` cannot return null here.
  const weekStart = fromZone({ date: startOfLocalWeek(now, DEFAULT_TIMEZONE), time: "00:00" }, DEFAULT_TIMEZONE)!;
  return {
    weekStart,
    lastWeekStart: new Date(weekStart.getTime() - WEEK_MS),
    now,
    aheadEnd: new Date(now.getTime() + WEEK_MS),
  };
}

export type DigestPass = {
  /** Opted in and not yet tried this week. */
  due: number;
  sent: number;
  /** Refused by the volume guard or the transport. The `OutboundMessage` row says which. */
  refused: number;
  /** Their week could not be read. They are tried again next tick. */
  failed: number;
  notes: string[];
};

type Recipient = {
  kind: "student" | "tutor";
  email: string;
  name: string;
  lines: (window: DigestWindow) => Promise<string[]>;
};

const OPTED_IN = {
  deletedAt: null,
  status: "active",
  notificationPrefs: { some: { channels: { has: "digest" } } },
} as const;

const fullName = (row: { firstName: string | null; lastName: string | null }) =>
  [row.firstName, row.lastName].filter(Boolean).join(" ").trim();

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** Everybody opted in, minus anybody already tried this week. */
async function dueRecipients(window: DigestWindow): Promise<Recipient[]> {
  const [studentRows, tutorRows, tried] = await Promise.all([
    prisma.user.findMany({
      // A null account type is an older or Google signup, which the student
      // layout keeps; staff are null too, hence the staff exclusion.
      where: { ...OPTED_IN, OR: [{ accountType: "student" }, { accountType: null }], staffMember: { is: null } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        studentProfile: { select: { contactTimezone: true } },
      },
    }),
    prisma.user.findMany({
      where: { ...OPTED_IN, accountType: "tutor", tutorProfile: { is: { deletedAt: null } } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        tutorProfile: { select: { id: true, displayName: true } },
      },
    }),
    prisma.outboundMessage.findMany({
      where: {
        templateKey: { in: [STUDENT_DIGEST_KEY, TUTOR_DIGEST_KEY] },
        createdAt: { gte: window.weekStart },
        // Throttled is the one refusal worth retrying: the per-recipient
        // ceiling clears within the hour. Every other status — sent, failed,
        // suppressed, even a "queued" row a crash left behind — means we
        // already spent this week's attempt, and a second digest is worse than
        // a missing one.
        status: { not: "throttled" },
      },
      select: { templateKey: true, toRef: true },
    }),
  ]);

  const done = new Set(tried.map((row) => `${row.templateKey}|${row.toRef}`));
  const fresh = (key: string, email: string) => !done.has(`${key}|${email.trim().toLowerCase()}`);

  const students = studentRows
    .filter((row) => fresh(STUDENT_DIGEST_KEY, row.email))
    .map(
      (row): Recipient => ({
        kind: "student",
        email: row.email,
        name: fullName(row),
        // The family's own zone when they gave one; otherwise IST, which every
        // time in the email names, so it is never a silent guess.
        lines: async (w) =>
          studentDigestLines(await loadStudentWeek(row.id, w), safeZone(row.studentProfile?.contactTimezone)),
      }),
    );

  const tutors = tutorRows.flatMap((row): Recipient[] => {
    const tutor = row.tutorProfile;
    if (!tutor || !fresh(TUTOR_DIGEST_KEY, row.email)) return [];
    return [
      {
        kind: "tutor",
        email: row.email,
        name: fullName(row) || tutor.displayName,
        lines: async (w) => tutorDigestLines(await loadTutorWeek(tutor.id, w)),
      },
    ];
  });

  return [...students, ...tutors];
}

/** True when this pass may send; false when another holds the lease. */
async function claimLease(): Promise<boolean> {
  const value = { at: new Date().toISOString() };
  const moved = await prisma.siteSetting.updateMany({
    where: { key: LEASE_KEY, updatedAt: { lte: new Date(Date.now() - LEASE_MS) } },
    data: { value },
  });
  if (moved.count > 0) return true;

  try {
    await prisma.siteSetting.create({ data: { key: LEASE_KEY, value } });
    return true;
  } catch (caught) {
    // The row exists and is fresh: another pass has it.
    if ((caught as { code?: unknown } | null)?.code === "P2002") return false;
    throw caught;
  }
}

function describe(caught: unknown): string {
  return caught instanceof Error ? caught.message : "an unknown error";
}

/**
 * Send this week's digests until the list, the deadline or the headroom runs out.
 *
 * Never throws: it runs inside the tick, and a broken digest must not cost the
 * scheduler its rules. Whatever it could not do is in `notes`.
 */
export async function sendWeeklyDigests(input: { now: Date; deadline: number }): Promise<DigestPass> {
  const pass: DigestPass = { due: 0, sent: 0, refused: 0, failed: 0, notes: [] };

  try {
    if (Date.now() > input.deadline) {
      pass.notes.push("The rules used the whole tick, so digests wait for the next one.");
      return pass;
    }

    const window = digestWindow(input.now);
    const due = await dueRecipients(window);
    pass.due = due.length;
    if (due.length === 0) return pass;

    if (!(await claimLease())) {
      pass.notes.push("Another tick is sending digests right now; this one left them to it.");
      return pass;
    }

    const [sentLastHour, studentRow, tutorRow] = await Promise.all([
      prisma.outboundMessage.count({
        where: {
          channel: "email",
          status: { in: [...SENT_STATUSES] },
          createdAt: { gte: new Date(Date.now() - HOUR_MS) },
        },
      }),
      loadTemplate(STUDENT_DIGEST_KEY),
      loadTemplate(TUTOR_DIGEST_KEY),
    ]);

    const weekOf = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: DEFAULT_TIMEZONE,
    }).format(window.weekStart);

    for (const [index, recipient] of due.entries()) {
      if (Date.now() > input.deadline) {
        pass.notes.push(`Out of time with ${due.length - index} digest(s) to go; the next tick carries on.`);
        break;
      }
      if (sentLastHour + pass.sent >= DIGEST_HOURLY_HEADROOM) {
        pass.notes.push(
          `Paused with ${due.length - index} digest(s) to go: ${sentLastHour + pass.sent} emails went out in the last hour, and digests stop at ${DIGEST_HOURLY_HEADROOM} to leave the rest of the cap for transactional mail.`,
        );
        break;
      }

      try {
        const lines = await recipient.lines(window);
        const student = recipient.kind === "student";
        const key = student ? STUDENT_DIGEST_KEY : TUTOR_DIGEST_KEY;
        const variables: TemplateVariables = {
          name: recipient.name,
          weekOf,
          summary: lines.join("\n"),
          summaryHtml: lines.map(escapeHtml).join("<br>"),
          ctaHref: `${SITE_URL}${student ? STUDENT_DASHBOARD : TUTOR_DASHBOARD}`,
        };

        // An enabled row for the key wins, exactly as for every other email;
        // the composer's own body is the floor when there is none or it breaks.
        const row = student ? studentRow : tutorRow;
        const body: TemplateBody =
          (row ? await renderTemplate(key, variables, row) : null) ??
          (student ? studentDigestEmail(variables) : tutorDigestEmail(variables));

        const result = await sendGuardedEmail({
          eventType: DIGEST_EVENT,
          to: recipient.email,
          subject: body.subject,
          html: body.html,
          text: body.text,
          templateKey: key,
        });
        if (result.ok) pass.sent += 1;
        else pass.refused += 1;
      } catch (caught) {
        pass.failed += 1;
        if (isMissingSchema(caught)) {
          // Every other person would fail on the same missing table.
          pass.notes.push("A table the digest reads is not on this environment, so the pass stopped.");
          break;
        }
        console.error(`[digest] could not compose a ${recipient.kind} digest:`, caught);
      }
    }
  } catch (caught) {
    pass.notes.push(`The digest pass stopped: ${describe(caught)}`);
    console.error("[digest] the weekly digest pass failed:", caught);
  }

  return pass;
}

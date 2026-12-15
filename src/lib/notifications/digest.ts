import "server-only";

import { prisma } from "@/lib/db";
import { automationEmail } from "@/lib/emails";
import { studentZones } from "@/lib/sessions/student-zones";
import { DEFAULT_TIMEZONE, fromZone, safeZone } from "@/lib/sessions/timezone";
import { loadStudentWeek, STUDENT_DIGEST_KEY, studentDigestEmail, studentDigestLines } from "@/lib/student/digest";
import { isMissingSchema } from "@/lib/student/payments";
import { startOfLocalWeek } from "@/lib/student/timezone";
import {
  loadRescheduleBacklog,
  loadTutorWeek,
  TUTOR_DIGEST_KEY,
  tutorDigestEmail,
  tutorDigestLines,
} from "@/lib/tutor/digest";

import { readHourlyCap, SENT_STATUSES, sendGuardedEmail } from "./send";
import { loadTemplate, renderTemplate, type TemplateBody, type TemplateVariables } from "./templates";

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
 * The digest stops at half the global hourly cap (the configured one; see
 * `readHourlyCap`).
 *
 * That cap applies to transactional mail too, and crossing it queues every
 * email after it — receipts and password resets included. A Monday batch must
 * never be the thing that spends it, so it leaves the second half to everything
 * else and carries on next tick.
 */
const digestHeadroom = async (): Promise<number> => Math.floor((await readHourlyCap()) / 2);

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

  // Every tutor's reschedule backlog, read once for the whole pass rather
  // than once per tutor (it is the platform's week of asks either way).
  let backlog: Promise<Map<string, number>> | null = null;
  const backlogFor = (w: DigestWindow) => (backlog ??= loadRescheduleBacklog(w));

  const studentsDue = studentRows.filter((row) => fresh(STUDENT_DIGEST_KEY, row.email));
  // Saved (their browser or account page), contact-window or city zone.
  const familyZones = await studentZones(studentsDue.map((row) => row.id));
  const students = studentsDue
    .map(
      (row): Recipient => ({
        kind: "student",
        email: row.email,
        name: fullName(row),
        // The family's own zone when we know it; otherwise IST, which every
        // time in the email names, so it is never a silent guess.
        lines: async (w) =>
          studentDigestLines(
            await loadStudentWeek(row.id, w),
            safeZone(familyZones.get(row.id) ?? row.studentProfile?.contactTimezone),
          ),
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
        lines: async (w) => tutorDigestLines(await loadTutorWeek(tutor.id, w, await backlogFor(w))),
      },
    ];
  });

  return [...students, ...tutors];
}

/** True when this pass may send; false when another holds the lease. */
async function claimLease(key: string = LEASE_KEY): Promise<boolean> {
  const value = { at: new Date().toISOString() };
  const moved = await prisma.siteSetting.updateMany({
    where: { key, updatedAt: { lte: new Date(Date.now() - LEASE_MS) } },
    data: { value },
  });
  if (moved.count > 0) return true;

  try {
    await prisma.siteSetting.create({ data: { key, value } });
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

    const [sentLastHour, studentRow, tutorRow, headroom] = await Promise.all([
      prisma.outboundMessage.count({
        where: {
          channel: "email",
          status: { in: [...SENT_STATUSES] },
          createdAt: { gte: new Date(Date.now() - HOUR_MS) },
        },
      }),
      loadTemplate(STUDENT_DIGEST_KEY),
      loadTemplate(TUTOR_DIGEST_KEY),
      digestHeadroom(),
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
      if (sentLastHour + pass.sent >= headroom) {
        pass.notes.push(
          `Paused with ${due.length - index} digest(s) to go: ${sentLastHour + pass.sent} emails went out in the last hour, and digests stop at ${headroom} to leave the rest of the cap for transactional mail.`,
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

/* -------------------------------------------------------------------------- */
/* The staff digest                                                           */
/* -------------------------------------------------------------------------- */

/** The staff digest's `OutboundMessage.templateKey`: how a week's attempt is recognised. */
export const STAFF_DIGEST_KEY = "staff.digest";
const STAFF_LEASE_KEY = "notifications.staff_digest.lease";
const STAFF_INBOX = "/admin/inbox";
/** Lines one email lists before "and N more". */
const STAFF_DIGEST_LINES = 25;
/** Unread rows read for one pass, across everybody. */
const STAFF_DIGEST_ROWS = 2_000;

export type StaffDigestPass = { due: number; sent: number; refused: number; failed: number };

/**
 * The weekly email of what staff chose to hear about in a digest.
 *
 * A staff rule whose channels include "digest" writes its recipients an
 * in-app row (`dispatchEvent`); urgent events break the digest at send time
 * and arrive at once. On the first sweep of the week, each active staff
 * member covered by a live digest rule gets one email listing last week's
 * UNREAD rows of the event kinds those rules cover, linking to the inbox.
 * Read rows are not repeated: the person has seen them.
 *
 * Once per person per week, keyed on the `OutboundMessage` row like the user
 * digest; nobody with nothing unread is emailed. Never throws.
 */
export async function sweepStaffDigest(now: Date): Promise<StaffDigestPass> {
  const pass: StaffDigestPass = { due: 0, sent: 0, refused: 0, failed: 0 };
  try {
    const window = digestWindow(now);

    const rules = await prisma.notificationRule.findMany({
      where: { enabled: true, dryRun: false, audience: { in: ["staff", "role"] }, channels: { has: "digest" } },
      select: { eventType: true, audience: true, audienceRef: true },
    });
    if (rules.length === 0) return pass;

    const [staff, tried] = await Promise.all([
      prisma.staffMember.findMany({
        where: { status: "active" },
        select: { id: true, level: true, user: { select: { email: true, firstName: true, lastName: true } } },
      }),
      prisma.outboundMessage.findMany({
        where: { templateKey: STAFF_DIGEST_KEY, createdAt: { gte: window.weekStart }, status: { not: "throttled" } },
        select: { toRef: true },
      }),
    ]);
    const done = new Set(tried.map((row) => row.toRef));

    // Each person's digest kinds: every "staff" rule, plus the "role" rules
    // for their level.
    const kindsFor = new Map<string, Set<string>>();
    for (const member of staff) {
      const email = member.user.email.trim().toLowerCase();
      if (!email || done.has(email)) continue;
      const kinds = new Set(
        rules
          .filter((rule) => rule.audience === "staff" || rule.audienceRef.trim() === member.level)
          .map((rule) => rule.eventType),
      );
      if (kinds.size > 0) kindsFor.set(member.id, kinds);
    }
    if (kindsFor.size === 0) return pass;

    const unread = await prisma.notification.findMany({
      where: {
        staffId: { in: [...kindsFor.keys()] },
        readAt: null,
        createdAt: { gte: window.lastWeekStart, lt: window.weekStart },
        kind: { in: [...new Set(rules.map((rule) => rule.eventType))] },
      },
      orderBy: { createdAt: "asc" },
      take: STAFF_DIGEST_ROWS,
      select: { staffId: true, kind: true, title: true },
    });

    const lines = new Map<string, string[]>();
    for (const row of unread) {
      if (!row.staffId || !kindsFor.get(row.staffId)?.has(row.kind)) continue;
      lines.set(row.staffId, [...(lines.get(row.staffId) ?? []), row.title]);
    }
    pass.due = lines.size;
    if (lines.size === 0) return pass;
    if (!(await claimLease(STAFF_LEASE_KEY))) return pass;

    const weekOf = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: DEFAULT_TIMEZONE,
    }).format(window.lastWeekStart);

    for (const member of staff) {
      const titles = lines.get(member.id);
      if (!titles) continue;
      try {
        const shown = titles.slice(0, STAFF_DIGEST_LINES);
        const body = automationEmail({
          heading: `Unread from the week of ${weekOf}: ${titles.length}`,
          greetingName: fullName(member.user),
          paragraphs: [
            `${titles.length} ${titles.length === 1 ? "notice you chose to get as a digest is" : "notices you chose to get as a digest are"} still unread:`,
            ...shown.map((title) => `• ${title}`),
            ...(titles.length > shown.length ? [`…and ${titles.length - shown.length} more in the inbox.`] : []),
            "Urgent notices are never held for this email; they reach you as they happen.",
          ],
          cta: { href: `${SITE_URL}${STAFF_INBOX}`, label: "Open the inbox" },
        });
        const result = await sendGuardedEmail({
          eventType: DIGEST_EVENT,
          templateKey: STAFF_DIGEST_KEY,
          to: member.user.email,
          subject: body.subject,
          html: body.html,
          text: body.text,
        });
        if (result.ok) pass.sent += 1;
        else pass.refused += 1;
      } catch (caught) {
        pass.failed += 1;
        console.error(`[notifications] staff digest for ${member.id} failed: ${describe(caught)}`);
      }
    }
  } catch (caught) {
    pass.failed += 1;
    console.error(`[notifications] the staff digest pass failed: ${describe(caught)}`);
  }
  return pass;
}

import "server-only";

import { weeklyDigest } from "@/app/(dashboard)/tutor/_lib/t5-view";
import { prisma } from "@/lib/db";
import { automationEmail } from "@/lib/emails";
import { add, formatMoney, toMoney, zero, type Money } from "@/lib/money/decimal";
import type { DigestWindow } from "@/lib/notifications/digest";
import type { TemplateBody, TemplateVariables } from "@/lib/notifications/templates";

/**
 * The tutor's weekly digest (teacherplan §T5): last week's classes, earnings,
 * new requests and anything needing them.
 *
 * The wording is `weeklyDigest` from the standing page, deliberately: the
 * email and the dashboard card are the same summary, and two phrasings of one
 * week is how a tutor ends up reporting a "discrepancy" that is only prose.
 * Who is opted in, the weekly dedupe and the send live in
 * `src/lib/notifications/digest.ts`.
 */

export const TUTOR_DIGEST_KEY = "tutor.digest";

export type TutorWeek = {
  /** Last week's classes, with whether the paperwork is done. */
  sessions: ReadonlyArray<{ status: string; registered: boolean; noted: boolean }>;
  /** Approved or paid statements whose period ended last week. `net` is the Decimal as a string. */
  payouts: ReadonlyArray<{ net: string; currency: string }>;
  newRequests: number;
  /** Classes a student asked to move last week that are still upcoming at the old time. */
  stillToMove: number;
  /** Handed-in homework with no mark yet, of any age: it is a to-do list, not news. */
  unmarked: number;
};

const need = (count: number, one: string, many: string) => ({
  label: count === 1 ? one : many,
  href: "/tutor",
  count,
});

export function tutorDigestLines(week: TutorWeek): string[] {
  const taught = week.sessions.filter((row) => row.status === "completed");

  // One figure per currency: rupees plus dirhams is not a total.
  const earned = new Map<string, Money>();
  for (const row of week.payouts) {
    earned.set(row.currency, add(earned.get(row.currency) ?? zero(), toMoney(row.net)));
  }

  return weeklyDigest({
    classesTaught: taught.length,
    classesCancelled: week.sessions.filter((row) => row.status === "cancelled" || row.status === "no_show").length,
    earnedDisplay:
      earned.size > 0 ? [...earned].map(([currency, total]) => formatMoney(total, currency)).join(" + ") : null,
    newRequests: week.newRequests,
    needsYou: [
      // Every class in the window is in the past, so "scheduled" means nobody
      // closed it. The family's digest says so; the tutor's must too, or "you
      // taught no classes" hides the one thing that needs them.
      need(
        week.sessions.filter((row) => row.status === "scheduled").length,
        "class from last week is still marked as scheduled",
        "classes from last week are still marked as scheduled",
      ),
      need(taught.filter((row) => !row.registered).length, "class still needs a register", "classes still need a register"),
      need(taught.filter((row) => !row.noted).length, "class still needs a lesson note", "classes still need a lesson note"),
      need(
        week.stillToMove,
        "class a student asked to move is still at its old time",
        "classes students asked to move are still at their old time",
      ),
      need(week.unmarked, "homework submission is waiting for a mark", "homework submissions are waiting for a mark"),
    ],
  }).map((line) => line.text);
}

/**
 * Every tutor's "asked to move, still at the old time" count for the week, in
 * two queries for the whole pass.
 *
 * The reschedule asks are `EventLog` rows that carry no tutor, so reading them
 * per tutor read the whole platform's week once for every tutor. Loaded once
 * here and handed to `loadTutorWeek`, the digest pass costs the same two
 * queries whether it covers five tutors or five hundred.
 */
export async function loadRescheduleBacklog(window: DigestWindow): Promise<Map<string, number>> {
  const asked = await prisma.eventLog.findMany({
    where: {
      type: "session.reschedule_requested",
      subjectType: "TeachingSession",
      createdAt: { gte: window.lastWeekStart, lt: window.weekStart },
    },
    select: { subjectId: true },
  });
  const ids = [...new Set(asked.flatMap((row) => (row.subjectId ? [row.subjectId] : [])))];
  if (ids.length === 0) return new Map();

  const grouped = await prisma.teachingSession.groupBy({
    by: ["tutorId"],
    where: { id: { in: ids }, status: "scheduled", scheduledAt: { gte: window.now } },
    _count: { _all: true },
  });
  return new Map(grouped.map((row) => [row.tutorId, row._count._all]));
}

/**
 * One tutor's week. `backlog` is `loadRescheduleBacklog`'s map, which a pass
 * over many tutors loads once; without it the asks are read for this tutor
 * alone, as before.
 */
export async function loadTutorWeek(
  tutorId: string,
  window: DigestWindow,
  backlog?: ReadonlyMap<string, number>,
): Promise<TutorWeek> {
  const lastWeek = { gte: window.lastWeekStart, lt: window.weekStart };

  const [sessions, payouts, newRequests, unmarked, asked] = await Promise.all([
    prisma.teachingSession.findMany({
      where: { tutorId, scheduledAt: lastWeek },
      select: { status: true, attendance: { select: { id: true } }, lessonNotes: { select: { id: true } } },
    }),
    prisma.payout.findMany({
      where: { tutorId, status: { in: ["approved", "paid"] }, periodEnd: lastWeek },
      select: { netAmount: true, currency: true },
    }),
    prisma.demoRequest.count({ where: { tutorId, createdAt: lastWeek } }),
    prisma.homeworkSubmission.count({ where: { reviewedAt: null, homework: { tutorId } } }),
    // Written by `requestRescheduleAction` in the student schedule. The event
    // carries no tutor, so it is narrowed to this tutor's classes below.
    backlog
      ? Promise.resolve([])
      : prisma.eventLog.findMany({
          where: { type: "session.reschedule_requested", subjectType: "TeachingSession", createdAt: lastWeek },
          select: { subjectId: true },
        }),
  ]);

  const askedIds = asked.flatMap((row) => (row.subjectId ? [row.subjectId] : []));
  const stillToMove = backlog
    ? (backlog.get(tutorId) ?? 0)
    : askedIds.length === 0
      ? 0
      : await prisma.teachingSession.count({
          where: { id: { in: askedIds }, tutorId, status: "scheduled", scheduledAt: { gte: window.now } },
        });

  return {
    sessions: sessions.map((row) => ({
      status: row.status,
      registered: row.attendance.length > 0,
      noted: row.lessonNotes.length > 0,
    })),
    payouts: payouts.map((row) => ({ net: row.netAmount.toString(), currency: row.currency })),
    newRequests,
    stillToMove,
    unmarked,
  };
}

/** The built-in body. An enabled `EmailTemplate` row for the key replaces it. */
export function tutorDigestEmail(variables: TemplateVariables): TemplateBody {
  const weekOf = variables.weekOf?.trim();
  return automationEmail({
    heading: weekOf ? `Your teaching week — ${weekOf}` : "Your teaching week",
    greetingName: variables.name?.trim() || null,
    paragraphs: [
      ...(variables.summary ?? "").split("\n").filter((line) => line.trim()),
      "You get this because you chose the digest in your notification settings under Messages. Switch it off there whenever you like.",
    ],
    ...(variables.ctaHref?.trim() ? { cta: { href: variables.ctaHref.trim(), label: "Open my dashboard" } } : {}),
  });
}

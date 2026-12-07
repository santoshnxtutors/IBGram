import "server-only";

import type { Prisma } from "@prisma/client";

import { openConversation } from "@/lib/chat/service";
import { emailLayout } from "@/lib/mail";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { DEFAULT_TIMEZONE, inZone } from "@/lib/sessions/timezone";

import { ensureStudioRoom } from "./provision";

/**
 * A confirmed demo is a Studio class.
 *
 * `DemoBooking` is the demo desk's row — the reminder sweep, the admin ledger
 * and the family's demo list all read it. The class itself is a
 * `TeachingSession`: both timetables, attendance, the lesson note and the room
 * hang off that, and `ensureStudioRoom` cannot open a room for anything else.
 * So a confirmed demo gets both, joined by `TeachingSession.bookingId` — the
 * link a reschedule already carries forward, and the one the student's classes
 * loader folds the pair into a single row on.
 *
 * Shared by the two places a demo is confirmed without a tutor pressing
 * Accept — a family booking a free slot, and the admin desk — so a demo means
 * the same thing whoever booked it.
 */

/** An hour: the length `t2-actions.ts` offers and `classes-loader.ts` assumes. */
export const DEMO_MINUTES = 60;

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");

/** A path, not a URL — the shape the chat's class card stores. */
export const studioPath = (sessionId: string) => `/studio/${sessionId}/`;

/** The same classroom, for an email, which has no page to be relative to. */
export const classroomUrl = (sessionId: string) => `${SITE}${studioPath(sessionId)}`;

/**
 * The class behind a demo, written inside the caller's transaction, after the
 * `DemoBooking` it belongs to. Returns the session id.
 */
/**
 * Keep a demo's BOOKING in step when its CLASS changes on a timetable.
 *
 * Since a demo became two rows (DemoBooking + TeachingSession), every path that
 * cancels or moves the class from a timetable — the tutor's, the student's,
 * the admin's — updated only the class. The booking stayed "confirmed" at the
 * old time: the demo desk listed a class that was not happening, and reminders
 * went out for it. `attachDemoSession` is the forward half; this is the reverse.
 *
 * Takes the CLASS id and finds its booking itself, so no caller has to widen a
 * select to carry `bookingId`. A class that is not a demo is a no-op. Only a
 * live booking (requested / confirmed) is touched — one already closed keeps
 * the history it has. Moving clears the reminder stamps, or the reminders for
 * the new time would never send.
 */
export async function syncDemoFromSession(
  tx: Prisma.TransactionClient,
  sessionId: string,
  change: { endedAs: "cancelled" | "no_show"; at: Date; reason: string | null } | { movedTo: Date },
): Promise<void> {
  const session = await tx.teachingSession.findUnique({ where: { id: sessionId }, select: { bookingId: true } });
  if (!session?.bookingId) return;
  const live = { id: session.bookingId, status: { in: ["requested" as const, "confirmed" as const] } };
  if ("movedTo" in change) {
    await tx.demoBooking.updateMany({
      where: live,
      data: { scheduledAt: change.movedTo, reminder24SentAt: null, reminder1SentAt: null },
    });
    return;
  }
  await tx.demoBooking.updateMany({
    where: live,
    data:
      change.endedAs === "no_show"
        ? { status: "no_show", noShowAt: change.at }
        : { status: "cancelled", cancelledAt: change.at, cancelReason: change.reason },
  });
}

export async function attachDemoSession(
  tx: Prisma.TransactionClient,
  input: {
    bookingId: string;
    /** A `Tutor` id. `DemoBooking.tutorId` is the tutor's `User` id — not interchangeable. */
    tutorId: string;
    tutorUserId: string;
    studentId: string;
    studentName: string;
    subject: string;
    scheduledAt: Date;
    durationMinutes: number;
    createdById: string | null;
    /** The zone the tutor's notification states the time in. */
    zone: string;
  },
): Promise<string> {
  const session = await tx.teachingSession.create({
    data: {
      tutorId: input.tutorId,
      studentId: input.studentId,
      bookingId: input.bookingId,
      subject: input.subject,
      scheduledAt: input.scheduledAt,
      durationMinutes: input.durationMinutes,
      mode: "online",
      status: "scheduled",
      createdById: input.createdById,
    },
    select: { id: true },
  });

  /**
   * The booking's join link is the classroom.
   *
   * Every older surface reads `DemoBooking.meetLink`. Left empty, the admin
   * desk flags the demo "Missing" and offers to create a Meet, and the demo
   * panel on /tutor/schedule offers "Start", which opens the legacy Jitsi room
   * — either way the tutor waits in one room while the family sits in the
   * Studio. The classroom path sends all of them to the one room, and keeps the
   * backend's accept path from minting a Meet, which it does only when this
   * column is empty.
   */
  await tx.demoBooking.update({
    where: { id: input.bookingId },
    data: { meetLink: studioPath(session.id) },
  });

  // Nobody pressed Accept, so this is how the tutor hears that a class landed
  // on their timetable. Urgent, because a demo can be booked for this evening.
  await tx.notification.create({
    data: {
      userId: input.tutorUserId,
      kind: "demo.booked",
      title: `Demo booked: ${input.subject}`,
      body: `${input.studentName}, ${inZone(input.scheduledAt, input.zone).label} (${input.zone}). It is on your timetable, with a classroom.`,
      href: "/tutor/schedule",
      priority: "urgent",
      subjectType: "TeachingSession",
      subjectId: session.id,
    },
  });

  return session.id;
}

type Party = { email: string; name: string };

/**
 * After the commit: the room, the chat thread, and one email each.
 *
 * Never throws, and runs outside the transaction for the reason `startClass`
 * gives: the class is already real and on both timetables, so a mail or chat
 * failure must not undo it. `ensureStudioRoom` runs again at join, so a room
 * that fails here opens later rather than being lost.
 */
export async function announceDemo(input: {
  sessionId: string;
  subject: string;
  startsAt: Date;
  minutes: number;
  /** Named in both emails. The tutor's own zone where it is known. */
  zone?: string;
  student: Party & { id: string };
  tutor: Party & { userId: string };
  /** A student account the admin desk created on the spot. */
  credentials?: { email: string; password: string } | null;
}): Promise<{ chatOpened: boolean; studentEmailed: boolean; tutorEmailed: boolean }> {
  await ensureStudioRoom(input.sessionId).catch(() => undefined);

  // A confirmed demo is what opens the family's thread with the tutor — the
  // rule the backend's accept path already follows.
  const chatOpened = await openConversation(input.student.id, input.tutor.userId).then(
    () => true,
    (error: unknown) => {
      console.error("[studio/demo] could not open the chat:", error);
      return false;
    },
  );

  const zone = input.zone ?? DEFAULT_TIMEZONE;
  const shared = {
    subject: input.subject,
    when: `${inZone(input.startsAt, zone).label} (${zone})`,
    minutes: input.minutes,
    url: classroomUrl(input.sessionId),
  };

  // `demo.confirmed` is transactional: this carries the only copy of the link
  // outside the dashboard, and sometimes a new account's first password.
  const [student, tutor] = await Promise.all([
    sendGuardedEmail({
      eventType: "demo.confirmed",
      to: input.student.email,
      ...demoEmail({
        ...shared,
        role: "student",
        recipient: input.student.name,
        other: input.tutor.name,
        credentials: input.credentials ?? null,
      }),
    }),
    sendGuardedEmail({
      eventType: "demo.confirmed",
      to: input.tutor.email,
      ...demoEmail({ ...shared, role: "tutor", recipient: input.tutor.name, other: input.student.name, credentials: null }),
    }),
  ]);

  return { chatOpened, studentEmailed: student.ok, tutorEmailed: tutor.ok };
}

/**
 * Escaped, unlike the older templates: the subject and both names are typed by
 * people, and this one is mailed to the other party.
 */
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string) => value.replace(/[&<>"']/g, (ch) => ENTITIES[ch] ?? ch);

const para = (html: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${html}</p>`;
const line = (label: string, value: string) =>
  `<p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>${label}:</strong> ${value}</p>`;
const box = (html: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;"><tr><td style="padding:16px 18px;">${html}</td></tr></table>`;

/**
 * Its own template rather than `demoScheduledEmail`, which is written for a
 * Meet: its button says "Join Google Meet" and it promises a calendar invite.
 * Both would be false here, and the first sends the family to a second room.
 */
function demoEmail(input: {
  role: "student" | "tutor";
  recipient: string;
  other: string;
  subject: string;
  when: string;
  minutes: number;
  url: string;
  credentials: { email: string; password: string } | null;
}) {
  const first = input.recipient.split(" ")[0] || "there";
  const lead =
    input.role === "student"
      ? `Your free demo with ${input.other} is booked.`
      : `${input.other} booked a free demo with you. It is on your timetable.`;
  const opens = "The classroom opens ten minutes before the start. It is the same link as on your dashboard.";

  const html = emailLayout(
    input.role === "student" ? "Your demo class is booked" : "A demo class is booked",
    para(`Hi ${escape(first)},`) +
      para(escape(lead)) +
      box(
        line("Subject", escape(input.subject)) +
          line("When", escape(input.when)) +
          line("Length", `${input.minutes} minutes`),
      ) +
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0;"><tr><td style="background:#0f766e;border-radius:8px;">
   <a href="${escape(input.url)}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">Open the classroom</a>
   </td></tr></table>` +
      para(opens) +
      (input.credentials
        ? box(
            line("Login email", escape(input.credentials.email)) +
              line("Password", `<code>${escape(input.credentials.password)}</code>`),
          ) + para("Please change this password after your first login.")
        : ""),
  );

  const text = [
    `Hi ${first},`,
    "",
    lead,
    "",
    `Subject: ${input.subject}`,
    `When: ${input.when}`,
    `Length: ${input.minutes} minutes`,
    "",
    `Open the classroom: ${input.url}`,
    opens,
    input.credentials ? `\nLogin: ${input.credentials.email}\nPassword: ${input.credentials.password}` : "",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: `Demo booked: ${input.subject}, ${input.when}`, html, text };
}

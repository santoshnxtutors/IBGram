import "server-only";

import type { Prisma } from "@prisma/client";

import { openConversation } from "@/lib/chat/service";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { demoLoginDetails, esc } from "@/lib/emails";
import { DEFAULT_TIMEZONE, inZone } from "@/lib/sessions/timezone";

import { ensureStudioRoom } from "./provision";
import { demoInvite } from "@/lib/booking/demo-calendar";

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
    minutes: String(input.minutes),
    url: classroomUrl(input.sessionId),
  };

  // `demo.confirmed` is transactional: this carries the only copy of the link
  // outside the dashboard, and sometimes a new account's first password.
  const credentials = input.credentials ?? null;
  const login = demoLoginDetails(credentials);
  // The calendar entry, in both emails — the same file the booking sheet offers
  // to download, so a family that closed the sheet still gets it.
  const invite = {
    filename: "ibgram-demo.ics",
    contentType: "text/calendar; charset=utf-8; method=PUBLISH",
    content: demoInvite({
      uid: input.sessionId,
      title: `IBGram demo: ${input.subject}`,
      startsAt: input.startsAt,
      minutes: input.minutes,
      url: shared.url,
      now: new Date(),
    }),
  };
  const [student, tutor] = await Promise.all([
    sendTemplatedEmail({
      eventType: "demo.confirmed",
      to: input.student.email,
      templateKey: "demo.booked",
      attachments: [invite],
      mustShow: credentials ? esc(credentials.password) : undefined,
      variables: {
        ...shared,
        name: input.student.name,
        heading: "Your demo class is booked",
        lead: `Your free demo with ${input.tutor.name} is booked.`,
        loginEmail: credentials?.email ?? "",
        password: credentials?.password ?? "",
        loginDetails: login.text,
        loginDetailsHtml: login.html,
      },
    }),
    sendTemplatedEmail({
      eventType: "demo.confirmed",
      to: input.tutor.email,
      templateKey: "demo.booked",
      attachments: [invite],
      variables: {
        ...shared,
        name: input.tutor.name,
        heading: "A demo class is booked",
        lead: `${input.student.name} booked a free demo with you. It is on your timetable.`,
      },
    }),
  ]);

  return { chatOpened, studentEmailed: student.ok, tutorEmailed: tutor.ok };
}

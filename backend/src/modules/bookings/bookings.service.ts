import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error.middleware";
import { getEnv } from "../../config/env";
import { sendMail } from "../../lib/mail";
import { demoConfirmedEmail, demoRequestedStudentEmail, demoRequestedTutorEmail } from "../../lib/emails";
import { cancelDemoMeeting, createDemoMeeting } from "../../lib/google-calendar";
import {
  isMinorAt,
  minorConsentVerdict,
  type MinorConsentVerdict,
  type ParentConsentRow,
} from "./minor-consent";

export type TutorCard = {
  id: string; // Tutor id
  slug: string;
  name: string;
  headline: string | null;
  subjects: string[];
  avatarUrl: string | null;
  rating: number | null;
  experienceYears: number | null;
  city: string | null;
  areas: string[];
  modes: Array<"online" | "home" | "hybrid">;
};

/** Same rewrite the public tutor pages use: legacy /uploads/<key> is served by /api/media/<key>. */
function avatarSrc(value: string | null): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (/^https?:\/\//.test(v)) return v;
  const path = v.startsWith("/") ? v : `/${v}`;
  return path.startsWith("/uploads/") ? `/api/media/${path.slice("/uploads/".length)}` : path;
}

/**
 * A party's display name. With no name on the account it fell back to the
 * email, which handed a tutor the student's address on a request they had not
 * accepted (Decision 6: masked until the match is accepted). `fallback` is the
 * neutral word used instead wherever the email must not show.
 */
function fullName(user: { firstName: string | null; lastName: string | null; email: string }, fallback?: string): string {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || fallback || user.email;
}

/** A demo the tutor has accepted, or that took place: the match is made. */
const ACCEPTED_DEMO = new Set(["confirmed", "completed", "no_show"]);

/** Every published tutor (the same set as the public /tutors page). */
export async function listTutors(): Promise<TutorCard[]> {
  const tutors = await prisma.tutor.findMany({
    where: { deletedAt: null, status: "active", approved: true },
    orderBy: [{ rating: { sort: "desc", nulls: "last" } }, { displayName: "asc" }],
    select: {
      id: true,
      slug: true,
      displayName: true,
      headline: true,
      avatarUrl: true,
      rating: true,
      experienceYears: true,
      subjects: { select: { subjectName: true }, orderBy: { priority: "asc" } },
      profile: { select: { metadata: true } },
      locations: {
        where: { isActive: true },
        orderBy: { priority: "asc" },
        select: { cityName: true, areaName: true, onlineTutoringAvailable: true, homeTutoringAvailable: true, hybridTutoringAvailable: true },
      },
    },
  });
  return tutors.map((t) => ({
    id: t.id,
    slug: t.slug,
    name: t.displayName,
    headline: t.headline,
    subjects: [...new Set(t.subjects.map((s) => s.subjectName))],
    avatarUrl: avatarSrc(t.avatarUrl),
    rating: t.rating,
    experienceYears: t.experienceYears,
    city: t.locations[0]?.cityName ?? null,
    areas: [...new Set(t.locations.map((l) => l.areaName).filter((a): a is string => Boolean(a)))],
    modes: teachingModes(t.profile?.metadata, t.locations),
  }));
}

/**
 * Admin stores modes verbatim in TutorProfile.metadata.teachingModes (free text such as
 * "online(usa/canada)"), so match by substring; fall back to the location flags.
 */
function teachingModes(
  metadata: unknown,
  locations: Array<{ onlineTutoringAvailable: boolean; homeTutoringAvailable: boolean; hybridTutoringAvailable: boolean }>,
): TutorCard["modes"] {
  const raw = (metadata as { teachingModes?: unknown } | null)?.teachingModes;
  const text = Array.isArray(raw) ? raw.join(" ").toLowerCase() : "";
  const has = (mode: "online" | "home" | "hybrid", flag: keyof (typeof locations)[number]) =>
    text ? text.includes(mode) : locations.some((l) => l[flag]);
  return (
    [
      ["online", "onlineTutoringAvailable"],
      ["home", "homeTutoringAvailable"],
      ["hybrid", "hybridTutoringAvailable"],
    ] as const
  )
    .filter(([mode, flag]) => has(mode, flag))
    .map(([mode]) => mode);
}

/* -------------------------------------------------------------------------- */
/* The under-18 gate (§S6)                                                    */
/* -------------------------------------------------------------------------- */

/** P2021/P2022 and the raw Postgres equivalents, by CODE and never by message
 *  text. A gate that 500s every demo request because a migration has not
 *  reached an environment is worse than one that admits it does not know. */
function isMissingSchema(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2021" || code === "P2022" || code === "42P01" || code === "42703";
}

/**
 * §S6's consent gate, against this student's real date of birth and real
 * consent rows. The rule itself is in `./minor-consent`, which holds no
 * database; this is only the reading.
 *
 * Both reads degrade to "we do not know" and never to "adult". A missing
 * table, a student with no profile, a profile with no date of birth: each
 * leaves `isMinor` null, which the rule answers with `AGE_UNKNOWN`. Assuming
 * adult is the one failure mode that would make this gate worse than not
 * having it.
 */
async function minorConsentFor(studentId: string, now: Date): Promise<MinorConsentVerdict> {
  let dateOfBirth: Date | null = null;
  try {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId: studentId },
      select: { dateOfBirth: true },
    });
    dateOfBirth = profile?.dateOfBirth ?? null;
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }

  const isMinor = isMinorAt(dateOfBirth, now);
  if (isMinor === false) return minorConsentVerdict({ isMinor, records: [] }, now);

  let records: ParentConsentRow[] = [];
  try {
    records = await prisma.consentRecord.findMany({
      where: { userId: studentId, kind: "parent-for-minor" },
      select: { granted: true, revokedAt: true, createdAt: true, grantedByUserId: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }

  return minorConsentVerdict({ isMinor, records }, now);
}

const PARTY_SELECT = { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } as const;

function shapeBooking(
  booking: {
    id: string;
    subject: string;
    scheduledAt: Date;
    status: string;
    notes: string | null;
    meetLink?: string | null;
    studentId: string;
    tutorId: string;
    createdAt: Date;
    student: { id: string; firstName: string | null; lastName: string | null; email: string; avatarUrl: string | null };
    tutor: { id: string; firstName: string | null; lastName: string | null; email: string; avatarUrl: string | null };
  },
  viewerId: string,
) {
  return {
    id: booking.id,
    subject: booking.subject,
    scheduledAt: booking.scheduledAt,
    status: booking.status,
    notes: booking.notes,
    meetLink: booking.meetLink ?? null,
    createdAt: booking.createdAt,
    viewerRole: booking.tutorId === viewerId ? "tutor" : "student",
    student: {
      id: booking.student.id,
      name: fullName(booking.student, booking.tutorId === viewerId && !ACCEPTED_DEMO.has(booking.status) ? "Student" : undefined),
      avatarUrl: booking.student.avatarUrl,
    },
    tutor: { id: booking.tutor.id, name: fullName(booking.tutor), avatarUrl: booking.tutor.avatarUrl },
  };
}

/**
 * Student requests a demo with a tutor (`tutorId` is the Tutor id). Tutors with
 * a login account get a DemoBooking on their dashboard; for the rest the request
 * becomes a ContactLead so the admin team can arrange it (booking is then null).
 */
export async function createBooking(
  studentId: string,
  input: { tutorId: string; subject: string; scheduledAt: string; notes?: string | null },
) {
  const subject = input.subject?.trim();
  if (!input.tutorId || !subject || !input.scheduledAt) {
    throw new AppError(400, "INVALID_BOOKING", "Tutor, subject and date/time are required.");
  }
  const when = new Date(input.scheduledAt);
  if (Number.isNaN(when.getTime())) throw new AppError(400, "INVALID_BOOKING", "Invalid date/time.");
  const notes = input.notes?.trim().slice(0, 2000) || null;

  const tutor = await prisma.tutor.findFirst({
    where: { id: input.tutorId, deletedAt: null, status: "active", approved: true },
    select: { userId: true, displayName: true, slug: true },
  });
  if (!tutor) throw new AppError(404, "TUTOR_NOT_FOUND", "That tutor is not available.");
  if (tutor.userId === studentId) throw new AppError(400, "INVALID_BOOKING", "You cannot book a demo with yourself.");

  /**
   * §S6's gate, before anything is written. Checked here rather than inside the
   * transaction so a refusal costs no rows at all.
   *
   * `AGE_UNKNOWN` does not refuse, and the gate's four distinct reasons are
   * what make that a decision rather than a leak. It means "ask for the date
   * of birth", and `StudentProfile.dateOfBirth` is new and optional, so
   * refusing on it would stop every existing account from requesting a demo
   * over a field none of them has filled in yet. It travels back on the
   * response instead, so the form can ask. The three consent reasons mean we
   * KNOW the student is under 18 and the agreement is not on record, and those
   * do refuse — that is the §S6 rule.
   */
  const consent = await minorConsentFor(studentId, new Date());
  if (!consent.ok && consent.code !== "AGE_UNKNOWN") {
    throw new AppError(403, consent.code, consent.message);
  }

  /**
   * A tutor who blocked this student gets no booking and no email.
   *
   * `UserBlock` promises "A blocking B stops B reaching A", and a booking puts
   * the student's own subject and notes on the tutor's desk and in their inbox.
   * The `DemoRequest` is still written, so the admin desk has the ask, and the
   * student gets the same answer a tutor with no login gives: a block is silent.
   *
   * A missing `UserBlock` table means nobody has blocked anybody. Any other
   * failure throws, because a database that cannot answer is not "not blocked".
   */
  const blocked = tutor.userId
    ? await prisma.userBlock
        .findUnique({
          where: { blockerId_blockedId: { blockerId: tutor.userId, blockedId: studentId } },
          select: { id: true },
        })
        .catch((error: unknown) => {
          if (isMissingSchema(error)) return null;
          throw error;
        })
    : null;
  const tutorUserId = blocked ? null : tutor.userId;
  const result = await prisma.$transaction(async (tx) => {
    const booking = tutorUserId
      ? await tx.demoBooking.create({
          data: { studentId, tutorId: tutorUserId, subject, scheduledAt: when, notes },
          include: { student: { select: PARTY_SELECT }, tutor: { select: PARTY_SELECT } },
        })
      : null;
    const request = await tx.demoRequest.create({
      data: { studentId, tutorId: input.tutorId, subject, preferredAt: when, notes, demoBookingId: booking?.id ?? null },
      select: { id: true },
    });
    return { booking, requestId: request.id, shaped: booking ? shapeBooking(booking, studentId) : null };
  });

  // Notify outside the transaction: a mail outage must not roll back the booking.
  if (result.booking) {
    const base = getEnv().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
    const { student, tutor: tutorUser } = result.booking;
    const nameOf = (u: { firstName: string | null; lastName: string | null; email: string }) =>
      [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;

    await Promise.all([
      sendMail({
        to: tutorUser.email,
        ...demoRequestedTutorEmail({
          tutorName: nameOf(tutorUser),
          // A request the tutor has not accepted: never the student's email.
          studentName: fullName(student, "A student"),
          subject,
          scheduledAt: when,
          notes,
          dashboardUrl: `${base}/tutor/`,
        }),
      }),
      sendMail({
        to: student.email,
        ...demoRequestedStudentEmail({
          studentName: nameOf(student),
          tutorName: tutor.displayName,
          subject,
          scheduledAt: when,
          dashboardUrl: `${base}/student/`,
        }),
      }),
    ]);
  }

  // `consent` rides along so the booking form can ask for the date of birth
  // when we still do not have one. Null when there is nothing to ask: a silent
  // field would have the student wondering why a later booking is refused.
  // `requestId` is the DemoRequest the demand desk works this ask from: the
  // site hands it to the Next app's lead intake (`ingestLead`, the one every
  // public form goes through), which only that app can run.
  return {
    booking: result.shaped,
    requestId: result.requestId,
    consent: consent.ok ? null : { code: consent.code, message: consent.message },
  };
}

/** The student's own demo requests with the tutor's card details, newest first. */
export async function listMyDemoRequests(studentId: string) {
  const requests = await prisma.demoRequest.findMany({
    where: { studentId },
    orderBy: { createdAt: "desc" },
    include: { tutor: { select: { id: true, slug: true, displayName: true, headline: true, avatarUrl: true } } },
  });
  const bookingIds = requests.map((r) => r.demoBookingId).filter((id): id is string => Boolean(id));
  const bookings = bookingIds.length
    ? await prisma.demoBooking.findMany({
        where: { id: { in: bookingIds } },
        select: { id: true, status: true, meetLink: true },
      })
    : [];
  const byId = new Map(bookings.map((b) => [b.id, b]));
  return requests.map((r) => ({
    id: r.id,
    subject: r.subject,
    preferredAt: r.preferredAt,
    notes: r.notes,
    status: r.status,
    createdAt: r.createdAt,
    demoBookingId: r.demoBookingId,
    demoBookingStatus: r.demoBookingId ? byId.get(r.demoBookingId)?.status ?? null : null,
    meetLink: r.demoBookingId ? byId.get(r.demoBookingId)?.meetLink ?? null : null,
    tutor: { ...r.tutor, avatarUrl: avatarSrc(r.tutor.avatarUrl) },
  }));
}

/** All bookings the user is part of (as student or tutor), newest first. */
export async function listMyBookings(userId: string) {
  const bookings = await prisma.demoBooking.findMany({
    where: { OR: [{ studentId: userId }, { tutorId: userId }] },
    orderBy: [{ scheduledAt: "desc" }],
    include: { student: { select: PARTY_SELECT }, tutor: { select: PARTY_SELECT } },
  });
  return bookings.map((b) => shapeBooking(b, userId));
}

/** A single booking the user is part of — used to gate the demo room. */
export async function getBookingForUser(userId: string, id: string) {
  const booking = await prisma.demoBooking.findFirst({
    where: { id, OR: [{ studentId: userId }, { tutorId: userId }] },
    include: { student: { select: PARTY_SELECT }, tutor: { select: PARTY_SELECT } },
  });
  if (!booking) throw new AppError(404, "BOOKING_NOT_FOUND", "Demo not found.");
  return shapeBooking(booking, userId);
}

/**
 * Has the Phase 7 `Thread` table been created? The rule
 * `src/lib/threads/dual-write.ts` uses, restated because this process cannot
 * import the Next app: only a positive answer is cached, so a transient failure
 * skips the mirror for one call rather than for the life of the process.
 * `current_schema()`, never 'public': the search_path here is `ibgram_app`.
 */
let threadsReady = false;
async function threadsTableReady(): Promise<boolean> {
  if (threadsReady) return true;
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = 'Thread'
      ) AS ok
    `;
    threadsReady = rows[0]?.ok === true;
    return threadsReady;
  } catch {
    return false;
  }
}

/**
 * Opens the student <-> tutor thread for a confirmed demo. `permanent` stays off
 * here: paying for the tutor is what makes the thread survive a cancellation.
 * Best-effort — a chat failure must not block the booking update or its emails.
 *
 * §5.4 step 3 dual-write, exactly as `openConversation` in
 * `src/lib/chat/service.ts` does it: the `Thread` and its two participants are
 * upserted in the SAME transaction as the conversation, so there is no window
 * in which one exists without the other. Skipped entirely until the table is
 * there. A mirror failure rolls the conversation back with it and is logged:
 * a half-written pair is the drift the nightly verifier fails on.
 */
async function openConversation(studentId: string, tutorId: string) {
  if (studentId === tutorId) return;
  try {
    const mirror = await threadsTableReady();
    await prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.upsert({
        where: { studentId_tutorId: { studentId, tutorId } },
        create: { studentId, tutorId, status: "active" },
        update: { status: "active" },
      });
      if (!mirror) return;

      const thread = await tx.thread.upsert({
        where: { conversationId: conversation.id },
        create: {
          kind: "tutoring",
          status: conversation.status,
          permanent: conversation.permanent,
          lastMessageAt: conversation.lastMessageAt,
          conversationId: conversation.id,
          // As old as the conversation it mirrors, as the backfill writes it.
          createdAt: conversation.createdAt,
        },
        update: { status: conversation.status, permanent: conversation.permanent },
        select: { id: true },
      });
      for (const [userId, role] of [
        [conversation.studentId, "student"],
        [conversation.tutorId, "tutor"],
      ] as const) {
        await tx.threadParticipant.upsert({
          where: { threadId_userId: { threadId: thread.id, userId } },
          create: { threadId: thread.id, userId, role, joinedAt: conversation.createdAt },
          update: { role },
        });
      }
    });
  } catch (error) {
    console.error("[bookings] could not open the chat:", error);
  }
}

const ALLOWED: Record<string, string[]> = {
  tutor: ["confirmed", "completed", "cancelled"],
  // Students can cancel, and mark completed when they leave a live class.
  student: ["completed", "cancelled"],
};

/** The statuses a demo can still leave. */
const LIVE = new Set(["requested", "confirmed"]);

/**
 * Update a booking's status. Tutors confirm/complete/cancel; students may cancel.
 *
 * A demo with a classroom is also a class: a `TeachingSession` joined to it by
 * `bookingId`, which both timetables, the room and every clash check read. So
 * a cancellation here cancels that class in the same transaction. Without it
 * the declined demo stays on both timetables with a working room and keeps
 * holding the tutor's hour.
 */
export async function updateBookingStatus(userId: string, id: string, status: string) {
  const booking = await prisma.demoBooking.findUnique({
    where: { id },
    select: { studentId: true, tutorId: true, status: true },
  });
  if (!booking || (booking.studentId !== userId && booking.tutorId !== userId)) {
    throw new AppError(404, "BOOKING_NOT_FOUND", "Demo not found.");
  }
  const role = booking.tutorId === userId ? "tutor" : "student";
  if (!ALLOWED[role].includes(status)) {
    throw new AppError(403, "FORBIDDEN_STATUS", "You cannot set the demo to that status.");
  }
  // Reviving a closed demo would confirm a booking whose class was cancelled
  // or moved with it. Repeating the closed status stays harmless.
  if (!LIVE.has(booking.status) && booking.status !== status) {
    throw new AppError(409, "DEMO_CLOSED", "This demo is already closed. Book a new one instead.");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.demoBooking.update({
      where: { id },
      data: { status: status as never },
      include: { student: { select: PARTY_SELECT }, tutor: { select: PARTY_SELECT } },
    });
    if (status === "cancelled") {
      await tx.teachingSession.updateMany({
        where: { bookingId: id, status: "scheduled" },
        data: {
          status: "cancelled",
          cancelledAt: new Date(),
          cancelledById: userId,
          cancellationNote: role === "tutor" ? "Demo declined by the tutor." : "Demo cancelled by the student.",
        },
      });
    }
    return row;
  });

  const nameOf = (u: { firstName: string | null; lastName: string | null; email: string }) =>
    [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;
  const base = getEnv().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");

  // Tutor accepted: mint the Meet link, store it, open the chat, then tell both sides.
  // A demo that is already a class carries its classroom path instead, so no
  // Meet is minted for it: that would be a second room.
  if (status === "confirmed") {
    await openConversation(updated.studentId, updated.tutorId);
    let meetLink = updated.meetLink;
    if (!meetLink) {
      const meeting = await createDemoMeeting({
        summary: `IB Gram demo: ${updated.subject}`,
        description: `Demo class between ${nameOf(updated.tutor)} (tutor) and ${nameOf(updated.student)} (student).`,
        startsAt: updated.scheduledAt,
        durationMinutes: 45,
        attendees: [updated.student.email, updated.tutor.email],
      });
      if (meeting) {
        meetLink = meeting.meetLink;
        await prisma.demoBooking.update({
          where: { id },
          data: { meetLink: meeting.meetLink, meetEventId: meeting.eventId },
        });
      }
    }

    // The classroom is stored as a path (`/studio/<id>/`); an email has no
    // page for it to be relative to.
    const joinUrl = meetLink?.startsWith("/") ? `${base}${meetLink}` : meetLink;

    await Promise.all([
      sendMail({
        to: updated.student.email,
        ...demoConfirmedEmail({
          recipientName: nameOf(updated.student), otherPartyName: nameOf(updated.tutor), viewerRole: "student",
          subject: updated.subject, scheduledAt: updated.scheduledAt, meetLink: joinUrl, dashboardUrl: `${base}/student/`,
        }),
      }),
      sendMail({
        to: updated.tutor.email,
        ...demoConfirmedEmail({
          recipientName: nameOf(updated.tutor), otherPartyName: nameOf(updated.student), viewerRole: "tutor",
          subject: updated.subject, scheduledAt: updated.scheduledAt, meetLink: joinUrl, dashboardUrl: `${base}/tutor/`,
        }),
      }),
    ]);
  }

  // Cancelling a confirmed demo should take the calendar invite down with it.
  if (status === "cancelled" && updated.meetEventId) {
    await cancelDemoMeeting(updated.meetEventId);
    await prisma.demoBooking.update({ where: { id }, data: { meetLink: null, meetEventId: null } });
  }

  return shapeBooking(updated, userId);
}

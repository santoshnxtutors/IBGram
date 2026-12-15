"use server";

import { prisma } from "@/lib/db";
import { isAttendanceStatus, type AttendanceStatus } from "@/lib/sessions/attendance";
import { proposeRoomAttendance, type PresenceRecord } from "@/lib/studio/attendance";
import { doubtsForSession } from "@/lib/studio/doubts";
import { lessonPagesFromEvents, tagLabel } from "@/lib/studio/pages";
import { presenceByRoom } from "@/lib/studio/presence-store";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { attendanceEvidence, buildRecap } from "@/lib/studio/recap";
import { participantOf } from "@/lib/studio/seat";

import { markAttendanceAction, noteHomeworkAction, saveLessonNoteAction } from "../../tutor/_lib/t3-actions";

/**
 * The teaching writes that happen INSIDE the lesson.
 *
 * ## None of the rules live here
 *
 * `saveLessonNoteAction` and `markAttendanceAction` in
 * `(dashboard)/tutor/_lib/t3-actions.ts` already decide what a lesson note and
 * an attendance mark mean — the delta arithmetic, the package consumption, the
 * ledger row, the parent notification, the audit row, all in one transaction.
 * Everything below resolves the room to its class, checks that the caller is
 * the tutor *of that room*, and then calls those. A second copy of the
 * attendance arithmetic in this file would be a second way to price an hour,
 * and the two would drift inside a month.
 *
 * ## Every action re-reads the caller
 *
 * A `"use server"` module is a public POST endpoint, so `roomId` is a claim.
 * `tutorRoom()` below is the same lookup `actions.ts` performs, narrowed to
 * the tutor: none of these functions takes a `userId`, and a refusal tells a
 * caller probing room ids nothing it did not already know.
 *
 * ## The private note is not in the draft
 *
 * `saveNoteDraftAction` has no `privateNote` parameter at all. `StudioEvent`
 * is the evidence stream §5.7.8 put in place of recording — it is read back by
 * the admin wall and it is what answers a dispute. A tutor's candid assessment
 * of a child does not belong in it, so the strongest available guarantee is
 * used: the function through which drafts are written cannot receive the
 * field. The private half reaches `LessonNote.privateNote` and nowhere else.
 *
 * `"use server"` permits async function exports only — no types, no constants.
 */

/** Ceilings, because these are public endpoints taking strings. */
const MAX_NOTE = 4_000;
const MAX_RECAP = 20_000;

/**
 * The tutor of this room, with the class attached. Null for anybody else.
 *
 * `participantOf` from `seat.ts`, narrowed: staff are
 * refused as well as students, because a lesson note is written by the person
 * who taught the lesson and an observer correcting one is an admin action with
 * its own audited surface.
 */
async function tutorRoom(roomId: string) {
  try {
    // The shared seat lookup, so a tutor ops removed from the class can no
    // longer write its note — the private copy here never read `removed`.
    const participant = await participantOf(roomId);
    if (!participant || participant.role !== "tutor" || participant.invisible) return null;

    const room = await prisma.studioRoom.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        sessionId: true,
        endedAt: true,
        session: {
          select: {
            subject: true,
            scheduledAt: true,
            durationMinutes: true,
            studentId: true,
            student: { select: { firstName: true, lastName: true, username: true } },
          },
        },
      },
    });
    if (!room) return null;

    return { userId: participant.userId, room };
  } catch (error) {
    // Without this, a database that has not had the Phase 11 migration applied
    // answers every one of these with a 500 mid-lesson.
    if (isStudioNotMigrated(error)) return null;
    throw error;
  }
}

function nameOf(
  person: { firstName?: string | null; lastName?: string | null; username?: string | null } | null,
  fallback: string,
): string {
  if (!person) return fallback;
  const full = [person.firstName, person.lastName].filter(Boolean).join(" ").trim();
  return full || person.username || fallback;
}

function text(value: unknown, ceiling: number): string {
  return typeof value === "string" ? value.trim().slice(0, ceiling) : "";
}

/** `YYYY-MM-DD` or nothing. Allow-listed because it reaches a stored string. */
function dueDate(value: unknown): string {
  const raw = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

/**
 * The date saved homework is due. `saveLessonNoteAction` keeps it on the
 * tracked `Homework` row, not in the note's words, so it is read from there.
 * Null when it could not be read, which is not the same as no date.
 */
async function savedDue(sessionId: string, homework: string | null | undefined): Promise<string | null> {
  if (!homework) return "";
  const tracked = await noteHomeworkAction(sessionId);
  return tracked.ok ? (tracked.homework?.due ?? "") : null;
}

/* -------------------------------------------------------------------------- */
/* 1 — the in-room lesson note                                                */
/* -------------------------------------------------------------------------- */

/**
 * Autosave the shared half of the note, so a dropped line does not lose it.
 *
 * One row per room and tutor, rewritten in place: it is saved every few seconds
 * of typing, and only the newest text is ever read. The id is the room and the
 * tutor, which is what keeps it to one.
 *
 * An ended room still takes it: the last of the typing can arrive just after End
 * class. The note desk (`loadNoteDesk`) starts that tutor's form from it then,
 * so a class ended without Save the note has not lost its write-up.
 *
 * Says whether the draft was kept, because the form says so to the tutor.
 */
export async function saveNoteDraftAction({
  roomId,
  topicsCovered,
  homework,
  homeworkDue,
}: {
  roomId: string;
  topicsCovered?: string;
  homework?: string;
  homeworkDue?: string;
}): Promise<{ ok: boolean }> {
  const topics = text(topicsCovered, MAX_NOTE);
  const work = text(homework, MAX_NOTE);
  const due = dueDate(homeworkDue);
  if (!topics && !work && !due) return { ok: false };

  const found = await tutorRoom(roomId);
  if (!found) return { ok: false };

  const id = `note.draft:${found.room.id}:${found.userId}`;
  // Three named fields. Never a spread, and `privateNote` is not a parameter
  // of this function, so there is nothing to leave out.
  const payload = { topicsCovered: topics, homework: work, homeworkDue: due };
  await prisma.studioEvent.upsert({
    where: { id },
    create: { id, roomId: found.room.id, actorUserId: found.userId, kind: "note.draft", payload },
    // The time moves with the text: a draft older than the saved note is
    // ignored when the form opens.
    update: { payload, at: new Date() },
  });
  return { ok: true };
}

/**
 * What to put in the note form when it opens.
 *
 * The saved `LessonNote` is the truth; a `note.draft` newer than the note's
 * `updatedAt` is unsaved typing and wins over it. The private note comes from
 * the row and never from a draft, because it was never written to one.
 *
 * Tutor-only, and the component refuses to mount for anybody else — two
 * independent checks, because this is the payload that carries the private
 * half.
 */
export async function loadRoomNoteAction({ roomId }: { roomId: string }): Promise<
  | {
      ok: true;
      topicsCovered: string;
      homework: string;
      homeworkDue: string;
      studentRating: string;
      privateNote: string;
      sharedWithParent: boolean;
      /** True when the values came from unsaved typing rather than a saved note. */
      fromDraft: boolean;
    }
  | { ok: false }
> {
  const found = await tutorRoom(roomId);
  if (!found) return { ok: false };

  const tutor = await prisma.tutor.findFirst({
    where: { userId: found.userId },
    select: { id: true },
  });

  const note = tutor
    ? await prisma.lessonNote.findUnique({
        where: { sessionId_tutorId: { sessionId: found.room.sessionId, tutorId: tutor.id } },
        select: {
          topicsCovered: true,
          homework: true,
          studentRating: true,
          privateNote: true,
          sharedWithParent: true,
          updatedAt: true,
        },
      })
    : null;

  const draft = await prisma.studioEvent.findFirst({
    where: { roomId: found.room.id, kind: "note.draft", actorUserId: found.userId },
    orderBy: { at: "desc" },
    select: { payload: true, at: true },
  });

  // A form opened without the date would save the homework back without it.
  const due = await savedDue(found.room.sessionId, note?.homework);
  if (due === null) return { ok: false };

  const base = {
    ok: true as const,
    topicsCovered: note?.topicsCovered ?? "",
    homework: note?.homework ?? "",
    homeworkDue: due,
    studentRating: note?.studentRating != null ? String(note.studentRating) : "",
    privateNote: note?.privateNote ?? "",
    sharedWithParent: note?.sharedWithParent ?? false,
    fromDraft: false,
  };

  const unsaved = draft && (!note || draft.at > note.updatedAt);
  if (!unsaved) return base;

  const payload = draft.payload as Record<string, unknown> | null;
  return {
    ...base,
    topicsCovered: text(payload?.topicsCovered, MAX_NOTE) || base.topicsCovered,
    homework: text(payload?.homework, MAX_NOTE) || base.homework,
    homeworkDue: dueDate(payload?.homeworkDue) || base.homeworkDue,
    fromDraft: true,
  };
}

/**
 * Save the note for real.
 *
 * Hands straight to `saveLessonNoteAction`, which owns the upsert, the
 * share transition, the parent notification built from two named fields, and
 * the audit row. The `note.saved` event written afterwards carries flags only
 * — never the text, and never the private note.
 */
export async function saveRoomNoteAction({
  roomId,
  topicsCovered,
  homework,
  homeworkDue,
  studentRating,
  privateNote,
  shareWithParent,
}: {
  roomId: string;
  topicsCovered?: string;
  homework?: string;
  homeworkDue?: string;
  studentRating?: string;
  privateNote?: string;
  shareWithParent?: boolean;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const found = await tutorRoom(roomId);
  // Uniform refusal: the same sentence a student probing a room id would get.
  if (!found) return { ok: false, error: "This class is not yours to write up." };

  const rating = text(studentRating, 1);

  const form = new FormData();
  form.set("sessionId", found.room.sessionId);
  form.set("topicsCovered", text(topicsCovered, MAX_NOTE));
  form.set("homework", text(homework, MAX_NOTE));
  form.set("homeworkDue", dueDate(homeworkDue));
  form.set("studentRating", /^[1-5]$/.test(rating) ? rating : "");
  form.set("privateNote", text(privateNote, MAX_NOTE));
  if (shareWithParent) form.set("sharedWithParent", "on");

  const result = await saveLessonNoteAction(form);
  if (!result.ok) return result;

  await prisma.studioEvent.create({
    data: {
      roomId: found.room.id,
      actorUserId: found.userId,
      kind: "note.saved",
      /* Flags, not content. This row is evidence that a note was written
       * during the lesson — which is the thing §5.7.8 wanted recorded — and
       * the note itself already lives in `LessonNote`, where the private
       * column can be left out of a query. */
      payload: {
        shared: Boolean(shareWithParent),
        hasHomework: Boolean(text(homework, MAX_NOTE)),
        hasPrivateNote: Boolean(text(privateNote, MAX_NOTE)),
      },
    },
  });

  return result;
}

/* -------------------------------------------------------------------------- */
/* 2 — attendance, proposed with its evidence                                 */
/* -------------------------------------------------------------------------- */

/**
 * What the room saw, and what it therefore suggests.
 *
 * `proposeRoomAttendance` does the deciding; this supplies it with the
 * participant rows and attaches the names and any mark already recorded. The
 * scheduled time and duration come from the class, not the room, so a room
 * that opened late does not make everybody late.
 */
export async function loadAttendanceProposalAction({ roomId }: { roomId: string }): Promise<
  | {
      ok: true;
      rows: Array<{
        userId: string;
        name: string;
        role: string;
        /** The room's suggestion, including "partial", for the evidence line. */
        proposed: string;
        prefill: AttendanceStatus | null;
        joinedAt: string | null;
        leftAt: string | null;
        presentMinutes: number;
        coveragePercent: number;
        rejoins: number;
        reasons: string[];
        /** What is already on the record, so a re-confirm is visibly a no-op. */
        marked: AttendanceStatus | null;
      }>;
    }
  | { ok: false }
> {
  const found = await tutorRoom(roomId);
  if (!found) return { ok: false };

  const participants = await prisma.studioParticipant.findMany({
    where: { roomId: found.room.id },
    select: {
      userId: true,
      role: true,
      invisible: true,
      joinedAt: true,
      leftAt: true,
      rejoinCount: true,
      user: { select: { firstName: true, lastName: true, username: true } },
    },
  });

  const marks = await prisma.attendance.findMany({
    where: { sessionId: found.room.sessionId },
    select: { userId: true, status: true },
  });
  const marked = new Map(marks.map((mark) => [mark.userId, mark.status]));

  const now = new Date();
  const ended = found.room.endedAt;
  const connected = (
    await presenceByRoom([{ id: found.room.id, until: ended && ended < now ? ended : now }])
  ).get(found.room.id);

  const records: PresenceRecord[] = participants.map((person) => {
    const seat = connected?.get(person.userId);
    return {
      userId: person.userId,
      role: person.role,
      joinedAt: person.joinedAt,
      leftAt: person.leftAt,
      rejoinCount: person.rejoinCount,
      // The media server's own sum across reconnects (the LiveKit webhook).
      // A seat it never reported stays null, and `attendance.ts` marks a
      // fragmented timeline uncertain rather than computing coverage from
      // join to leave.
      connectedSeconds: seat?.measured ? seat.connectedSeconds : null,
    };
  });

  const proposals = proposeRoomAttendance(
    records,
    {
      scheduledAt: found.room.session.scheduledAt,
      durationMinutes: found.room.session.durationMinutes,
    },
    now,
    { invisibleUserIds: participants.filter((p) => p.invisible).map((p) => p.userId) },
  );

  const byId = new Map(records.map((record) => [record.userId, record]));
  const nameById = new Map(
    participants.map((person) => [
      person.userId,
      nameOf(person.user, person.role === "tutor" ? "You" : "Student"),
    ]),
  );

  return {
    ok: true,
    rows: proposals.map((proposal) => {
      const record = byId.get(proposal.userId)!;
      const evidence = attendanceEvidence(record, proposal, now);
      const existing = marked.get(proposal.userId);
      return {
        userId: proposal.userId,
        name: nameById.get(proposal.userId) ?? "Student",
        role: proposal.role,
        proposed: proposal.status,
        prefill: evidence.prefill,
        joinedAt: evidence.joinedAt ? evidence.joinedAt.toISOString() : null,
        leftAt: evidence.leftAt ? evidence.leftAt.toISOString() : null,
        presentMinutes: evidence.presentMinutes,
        coveragePercent: evidence.coveragePercent,
        rejoins: evidence.rejoins,
        reasons: evidence.reasons,
        marked: isAttendanceStatus(existing) ? existing : null,
      };
    }),
  };
}

/**
 * The tutor's confirmation. The only thing that ever writes attendance.
 *
 * Nothing above this line writes a mark — presence proposes, a human disposes,
 * because `markAttendanceAction` moves the family's package balance, the
 * tutor's earnings row and a notification in one transaction. It also applies
 * a delta over the existing marks, which is what makes a second tap on a slow
 * phone free: four reconnects confirmed once are one attendance, and confirmed
 * twice they are still one.
 */
export async function confirmAttendanceAction({
  roomId,
  studentStatus,
  tutorStatus,
  note,
}: {
  roomId: string;
  studentStatus: string;
  tutorStatus: string;
  note?: string;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  // Allow-listed before anything else: these strings reach a column, and the
  // four marks are what every reader of that column expects to find.
  if (!isAttendanceStatus(studentStatus)) return { ok: false, error: "Pick a mark for the student." };
  const tutorMark = isAttendanceStatus(tutorStatus) ? tutorStatus : "present";

  const found = await tutorRoom(roomId);
  if (!found) return { ok: false, error: "This class is not yours to mark." };

  const form = new FormData();
  form.set("sessionId", found.room.sessionId);
  form.set("studentStatus", studentStatus);
  form.set("tutorStatus", tutorMark);
  form.set("note", text(note, 500));

  const result = await markAttendanceAction(form);
  if (!result.ok) return result;

  await prisma.studioEvent.create({
    data: {
      roomId: found.room.id,
      actorUserId: found.userId,
      kind: "attendance.confirmed",
      /* The evidence the tutor confirmed against, kept beside the mark. When
       * a family disputes an hour months later, "the room saw this and a
       * person agreed with it" is a different and much better answer than the
       * mark on its own. */
      payload: { studentStatus, tutorStatus: tutorMark },
    },
  });

  return result;
}

/* -------------------------------------------------------------------------- */
/* 3 — the recap                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The recap, assembled from rows that exist.
 *
 * Every value handed to `buildRecap` is read from a table here. There is no
 * model in this path and §5.7.9 is explicit that there must not be: a parent
 * reads this, and a sentence nobody wrote about a lesson nobody taught is the
 * one failure this product cannot absorb.
 */
export async function loadRecapAction({ roomId }: { roomId: string }): Promise<
  { ok: true; body: string } | { ok: false }
> {
  const found = await tutorRoom(roomId);
  if (!found) return { ok: false };

  const tutor = await prisma.tutor.findFirst({
    where: { userId: found.userId },
    select: { id: true },
  });

  const note = tutor
    ? await prisma.lessonNote.findUnique({
        where: { sessionId_tutorId: { sessionId: found.room.sessionId, tutorId: tutor.id } },
        // `privateNote` is NOT selected. The recap is the one payload in this
        // room a parent reads, and the column exists so this query can leave
        // it out rather than so a later filter can strip it.
        select: { topicsCovered: true, homework: true },
      })
    : null;

  const pages = lessonPagesFromEvents(
    await prisma.studioEvent.findMany({
      // `page.still` too: a page only drawn on and saved has no other row.
      where: { roomId: found.room.id, kind: { in: ["page.add", "page.tag", "page.still"] } },
      orderBy: { at: "asc" },
      select: { kind: true, payload: true },
      // The class record's limit for the same rows, so the two lists agree.
      take: 1_000,
    }),
  );

  const doubts = await doubtsForSession(found.room.sessionId);

  const marks = await prisma.attendance.findMany({
    where: { sessionId: found.room.sessionId },
    select: {
      status: true,
      user: { select: { firstName: true, lastName: true, username: true } },
    },
  });

  const due = await savedDue(found.room.sessionId, note?.homework);
  if (due === null) return { ok: false };

  const recap = buildRecap({
    studentName: nameOf(found.room.session.student, "Your child"),
    subject: found.room.session.subject,
    // Formatted here, not in `recap.ts`, which owns no clock and no zone.
    date: found.room.session.scheduledAt.toISOString().slice(0, 10),
    topicsCovered: note?.topicsCovered ?? null,
    homework: note?.homework || null,
    homeworkDue: due || null,
    boardPages: pages.map((page, index) => ({
      label: `Page ${index + 1}`,
      syllabusPoint: tagLabel(page.tag) || null,
    })),
    doubts: doubts.map((doubt) => ({ text: doubt.text })),
    attendance: marks.map((mark) => ({
      name: nameOf(mark.user, "Student"),
      status: isAttendanceStatus(mark.status) ? mark.status : null,
    })),
  });

  return { ok: true, body: recap.body };
}

/**
 * Keep the recap the tutor edited, as the room's record of what was sent.
 *
 * Written to `StudioEvent` rather than over the lesson note: `topicsCovered`
 * and `homework` are structured columns the student's homework list reads, and
 * overwriting them with a prose recap would break that list to save a table.
 *
 * Sharing the recap with the family is deliberately NOT done here — the note's
 * own share transition is the single audited path to a parent's inbox, and a
 * second notifier would be a second thing to keep correct.
 */
export async function saveRecapAction({
  roomId,
  body,
}: {
  roomId: string;
  body: string;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const edited = text(body, MAX_RECAP);
  if (!edited) return { ok: false, error: "There is nothing in the recap to keep." };

  const found = await tutorRoom(roomId);
  if (!found) return { ok: false, error: "This class is not yours to write up." };

  await prisma.studioEvent.create({
    data: {
      roomId: found.room.id,
      actorUserId: found.userId,
      kind: "recap.saved",
      payload: { body: edited },
    },
  });

  return { ok: true, message: "Recap kept with the lesson record." };
}

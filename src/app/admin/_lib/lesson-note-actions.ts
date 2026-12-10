"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { isMissingColumnError } from "./sessions";
import type { SessionActionResult } from "./sessions-shared";

/**
 * The lesson-note write path: the tutor writes, the family reads the shared
 * half, operations can correct it and the audit trail says which of the two
 * happened.
 *
 * Until this file existed the console could only READ a note —
 * `grep "lessonNote.create"` over `src/app` returned nothing — so the section
 * on `/admin/sessions/[id]` could only ever say "the tutor has not written a
 * note for this class yet".
 *
 * ## The one rule everything else is arranged around
 *
 * **`privateNote` never leaves the staff surfaces.** It is a separate column
 * rather than a flag beside one body of text (see the schema comment) so that
 * the payload a parent receives can be *built* without it rather than *filtered
 * of* it. The family notification below is the only place in this file that
 * writes text a non-staff reader will see, and it is assembled from two named
 * fields — never from a spread of the note row, and never from a `select` that
 * happens not to ask for the private column today.
 *
 * ## Why one action and not three
 *
 * Saving the note and sharing it are one submit, because a tutor writing up a
 * class decides both at once. The *transition* is still a single, guarded one:
 * the content goes in through an `upsert` on `@@unique([sessionId, tutorId])`,
 * and `sharedWithParent` moves only through a compare-and-swap whose `where`
 * carries the old value. Two concurrent submits therefore produce one row and
 * exactly one notification — the guard is the row lock, not an `if`.
 *
 * `"use server"` means this file may export async functions and nothing else:
 * no schema, no constant, no type-as-value. The zod schema and the helpers
 * below are module locals for that reason, and `page-exports.test.ts` fails the
 * build if that slips.
 */

const SESSIONS = "/admin/sessions";

/** A refusal raised INSIDE the transaction, to roll it back. */
class LessonNoteRefused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof LessonNoteRefused) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before saving."
      : "You do not have access to do that.";
  }
  // Both predicates, matched by CODE and SQLSTATE only: the Phase 8 migration
  // creates `LessonNote` AND adds columns, so an environment part-way through
  // answers with P2022 rather than P2021. Both are the same fact to the person
  // looking at the form, and a message-text match is a driver version away
  // from turning a swallowed error into a swallowed outage.
  if (isMissingTableError(caught) || isMissingColumnError(caught)) {
    return "The teaching tables are not available on this environment yet — the Phase 8 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/* -------------------------------------------------------------------------- */
/* Schema — a message on every rule                                           */
/* -------------------------------------------------------------------------- */

/**
 * The bundled zod renders "Invalid input" for any rule without its own
 * message, which tells a tutor nothing about which field is wrong. Every rule
 * here carries one.
 */
const noteSchema = z.object({
  sessionId: z.string({ message: "Which class is this note for?" }).trim().min(1, "Which class is this note for?"),
  topicsCovered: z
    .string({ message: "Write what the lesson covered." })
    .trim()
    .min(3, "Write at least a few words about what the lesson covered.")
    .max(4000, "Keep the topics under 4000 characters."),
  homework: z
    .string({ message: "Homework must be text." })
    .trim()
    .max(4000, "Keep the homework under 4000 characters."),
  /**
   * Parsed as the string a `FormData` actually carries, not through
   * `z.coerce.number()`: coercion turns `""` into `0` and then reports it as
   * "too small", which sends a tutor looking for a number they never typed.
   * Blank is a legitimate answer — not every lesson gets a mark.
   */
  studentRating: z
    .string({ message: "A rating must be text." })
    .trim()
    .regex(/^[1-5]?$/, "Rate the student 1 to 5, or leave it blank."),
  privateNote: z
    .string({ message: "A private note must be text." })
    .trim()
    .max(4000, "Keep the private note under 4000 characters."),
  sharedWithParent: z.string({ message: "The share choice must be text." }).trim(),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit row."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/** A checkbox arrives as `"on"`, or not at all. */
function isChecked(value: string): boolean {
  return value === "on" || value === "true" || value === "1";
}

/**
 * What the audit row records about the note.
 *
 * The private half is recorded as "there is one" rather than verbatim. The
 * audit trail is read by everyone holding `logs.view`, which is a wider set
 * than the teaching surfaces, and the fact a dispute turns on is *that
 * operations rewrote the tutor's assessment*, not the wording of it — which is
 * still on the row itself, where the tutor put it.
 */
function auditable(note: {
  topicsCovered: string;
  homework: string | null;
  studentRating: number | null;
  privateNote: string | null;
  sharedWithParent: boolean;
}): Record<string, unknown> {
  return {
    topicsCovered: note.topicsCovered,
    homework: note.homework,
    studentRating: note.studentRating,
    sharedWithParent: note.sharedWithParent,
    hasPrivateNote: Boolean(note.privateNote),
  };
}

/* -------------------------------------------------------------------------- */
/* Write                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Write up a class, or correct the write-up.
 *
 * `tutorId` comes from the SESSION and never from the form. A form-supplied
 * tutor id would let whoever can open this page file a note under another
 * tutor's name — and the note is the record a billing dispute and a parent
 * complaint are both settled against.
 *
 * Nothing throws. A thrown server action reaches the browser as an opaque
 * digest, and a tutor who cannot tell whether their note saved writes it
 * again.
 */
export async function saveLessonNoteAction(form: FormData): Promise<SessionActionResult> {
  const parsed = noteSchema.safeParse({
    sessionId: form.get("sessionId") ?? "",
    topicsCovered: form.get("topicsCovered") ?? "",
    homework: form.get("homework") ?? "",
    studentRating: form.get("studentRating") ?? "",
    privateNote: form.get("privateNote") ?? "",
    sharedWithParent: form.get("sharedWithParent") ?? "",
    reason: form.get("reason") ?? "",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const share = isChecked(input.sharedWithParent);
  const rating = input.studentRating === "" ? null : Number(input.studentRating);
  const homework = input.homework || null;
  const privateNote = input.privateNote || null;

  try {
    // Always confirmed, never a bare capability. Every write here either
    // records what a tutor said about a child or changes what a tutor said
    // about a child, and the typed reason is what makes the second one
    // distinguishable from the first six months later.
    const ctx = await requireConfirmed("sessions.manage", input.reason);

    const session = await prisma.teachingSession.findUnique({
      where: { id: input.sessionId },
      select: {
        id: true,
        status: true,
        subject: true,
        tutorId: true,
        studentId: true,
        tutor: { select: { userId: true } },
        lessonNotes: {
          select: {
            id: true,
            tutorId: true,
            topicsCovered: true,
            homework: true,
            studentRating: true,
            privateNote: true,
            sharedWithParent: true,
          },
        },
      },
    });
    if (!session) return { ok: false, error: "That class no longer exists." };

    /**
     * A class that never happened has no lesson to write up.
     *
     * Refused in words rather than silently accepted, because a note on a
     * cancelled class is how "we taught it" ends up on the record of an hour
     * nobody attended — and that is the record the family is invoiced against.
     *
     * ponytail: checked here rather than claimed in a `where`, since a
     * `LessonNote` write cannot carry the session's status. A cancellation
     * landing between this read and the write leaves a note on a cancelled
     * class, which operations can see and delete; move the status onto the
     * note's own `where` only if that ever actually happens.
     */
    if (session.status === "cancelled") {
      return {
        ok: false,
        error:
          "This class was cancelled, so there is no lesson to write up. If it did go ahead, correct the status first.",
      };
    }
    if (session.status === "no_show") {
      return {
        ok: false,
        error:
          "Nobody joined this class, so there is no lesson to write up. If it did go ahead, correct the attendance first.",
      };
    }
    if (session.status === "rescheduled") {
      return { ok: false, error: "This class was moved. Write the note on the class that replaced it." };
    }

    const existing = session.lessonNotes.find((note) => note.tutorId === session.tutorId) ?? null;

    /**
     * Was this the tutor's own write, or operations changing it?
     *
     * `impersonating` is checked first and deliberately: while viewing as the
     * tutor, `ctx.userId` IS the tutor's id, and treating that as the tutor
     * writing their own note would let an operator file a candid assessment of
     * a child under a tutor's name with nothing on the audit row to say
     * otherwise.
     */
    const tutorUserId = session.tutor?.userId ?? null;
    const byTutor = !ctx.impersonating && tutorUserId !== null && tutorUserId === ctx.userId;

    const after = auditable({
      topicsCovered: input.topicsCovered,
      homework,
      studentRating: rating,
      privateNote,
      sharedWithParent: share,
    });

    const outcome = await mutateAs(ctx, {
      // Two verbs, because "the tutor wrote this" and "operations rewrote what
      // the tutor wrote" are different facts and the audit trail has to be able
      // to tell them apart without reading the metadata.
      action: byTutor ? "lesson_note.written" : "lesson_note.ops_edited",
      entityType: "LessonNote",
      entityId: existing?.id,
      reason: input.reason,
      before: existing ? auditable(existing) : null,
      after,
      metadata: {
        sessionId: session.id,
        tutorId: session.tutorId,
        authoredBy: byTutor ? "tutor" : "ops",
        created: !existing,
        ...(ctx.impersonating ? { whileViewingAs: ctx.impersonating.userId } : {}),
      },
      run: async (tx) => {
        /* 1 ── the note itself.
         *
         * `upsert` on the unique pair, so editing is an update and a second
         * submit is not a second note: the guard is the constraint, not an
         * if-then-insert that two tabs can both pass.
         *
         * `sharedWithParent` is absent from `update` and false in `create` on
         * purpose. It moves ONLY through the swap below, so the notification is
         * raised by exactly one transition and not by whichever of two racing
         * submits happens to write the row. */
        const saved = await tx.lessonNote.upsert({
          where: { sessionId_tutorId: { sessionId: session.id, tutorId: session.tutorId } },
          create: {
            sessionId: session.id,
            tutorId: session.tutorId,
            topicsCovered: input.topicsCovered,
            homework,
            studentRating: rating,
            privateNote,
            sharedWithParent: false,
          },
          update: {
            topicsCovered: input.topicsCovered,
            homework,
            studentRating: rating,
            privateNote,
          },
          select: { id: true },
        });

        /* 1b ── the tracked homework row follows the words, as on the tutor's
         * own save. Without this an ops edit changed `LessonNote.homework` but
         * the student's homework list (which reads `Homework`) kept the old
         * text, and clearing it left homework the student could still hand in.
         * This form has no due date or files, so an edit keeps the row's own. */
        const tracked = await tx.homework.findFirst({
          where: { lessonNoteId: saved.id, tutorId: session.tutorId },
          orderBy: { createdAt: "asc" },
          select: { id: true, _count: { select: { submissions: true } } },
        });
        if (homework) {
          if (tracked) await tx.homework.update({ where: { id: tracked.id }, data: { body: homework } });
          else {
            await tx.homework.create({
              data: {
                body: homework,
                sessionId: session.id,
                lessonNoteId: saved.id,
                tutorId: session.tutorId,
                studentId: session.studentId,
              },
            });
          }
        } else if (tracked) {
          if (tracked._count.submissions > 0) {
            throw new LessonNoteRefused(
              "The student has already handed this homework in, so it cannot be taken off the note. Change its wording instead.",
            );
          }
          await tx.homework.delete({ where: { id: tracked.id } });
        }

        if (!share) {
          /* Un-sharing is the mirror swap. Claimed through the `where` so a
           * second submit is a no-op rather than a second audit-worthy event. */
          await tx.lessonNote.updateMany({
            where: { sessionId: session.id, tutorId: session.tutorId, sharedWithParent: true },
            data: { sharedWithParent: false },
          });
          return { id: saved.id, notified: 0, shared: false };
        }

        const claimed = await tx.lessonNote.updateMany({
          where: { sessionId: session.id, tutorId: session.tutorId, sharedWithParent: false },
          data: { sharedWithParent: true },
        });
        if (claimed.count !== 1) return { id: saved.id, notified: 0, shared: true };

        if (!session.studentId) return { id: saved.id, notified: 0, shared: true };

        /* 2 ── the family's copy.
         *
         * Inside the transaction, so a family is never told about a note the
         * row does not carry.
         *
         * **This is the payload that leaves the staff surfaces.** It is built
         * from two named fields and nothing else. Not a spread of the note, not
         * a template over the row — because a spread is one careless `select`
         * away from putting `privateNote` in a parent's inbox, and that is
         * unrecallable. `studentRating` is left out for the same reason: the
         * schema calls it "the tutor's read on how the student did", which is
         * not plainly the shared half, and widening this payload later is one
         * line while narrowing it after a parent has read it is impossible. */
        const body = [
          `Topics covered: ${input.topicsCovered}`,
          homework ? `Homework: ${homework}` : null,
        ]
          .filter((line): line is string => line !== null)
          .join("\n");

        /* The family's current parents/guardians; with none on file the student
         * is told directly, because silence is worse than telling the wrong one
         * of two people. Same resolution as the attendance notification. */
        const members = await tx.familyMember.findMany({
          where: {
            leftAt: null,
            family: { members: { some: { userId: session.studentId, leftAt: null } } },
          },
          select: { userId: true, role: true },
        });
        // `role` is free text and an import writes "Parent": read it as family.ts does.
        const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
        const recipients = [...new Set(parents.map((parent) => parent.userId))];
        if (recipients.length === 0) recipients.push(session.studentId);

        await tx.notification.createMany({
          data: recipients.map((userId) => ({
            userId,
            kind: "session.lesson_note",
            title: `${session.subject} — lesson note`,
            body,
            href: "/student/schedule",
            priority: "normal",
            subjectType: "LessonNote",
            subjectId: saved.id,
          })),
        });

        return { id: saved.id, notified: recipients.length, shared: true };
      },
    });

    revalidatePath(SESSIONS);
    revalidatePath(`${SESSIONS}/${session.id}`);

    const saved = existing ? "Note updated." : "Note saved.";
    if (!outcome.shared) return { ok: true, message: `${saved} Not shared with the family.` };
    if (outcome.notified > 0) {
      return {
        ok: true,
        message: `${saved} Shared with the family — ${outcome.notified} notified. The private note was not sent.`,
      };
    }
    return {
      ok: true,
      message: `${saved} ${
        session.studentId ? "Already shared with the family." : "No student is attached, so nobody was told."
      }`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

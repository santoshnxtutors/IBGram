"use server";

import { revalidatePath } from "next/cache";

import {
  assignmentDraft,
  assignmentProblems,
  assignmentSummary,
  type AssignmentDraft,
  type AssignmentTutor,
} from "@/lib/admin/assignment";
import { openConversation } from "@/lib/chat/service";
import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";
import { inTerritory } from "../_lib/record-scope";

/**
 * Assign a tutor to a student, for a period.
 *
 * ## What this replaces
 *
 * "Pair an existing student with a tutor" opened a chat thread and stopped
 * there. It was a demo: nothing recorded what the tutor was teaching, how many
 * lessons the student had, what a lesson cost, when it ran out, or who decided
 * any of it. The row it wrote (`Conversation`) is a messaging object, so a
 * month later nobody could answer "does this student still have lessons with
 * this tutor" without asking the tutor.
 *
 * An assignment writes a `TuitionPackage` — the model that already holds a
 * student, a tutor, a subject, a session count, a rate, a start and an expiry —
 * and THEN opens the thread, reusing `openConversation` rather than restating
 * it. The chat is a consequence of the assignment, not the assignment itself.
 *
 * ## Nothing throws
 *
 * A thrown server action arrives in the browser as an opaque digest, so an
 * operator who has just assigned a tutor would not know whether it landed, and
 * would do it again. Every path returns a result object, and the rules
 * (`src/lib/admin/assignment.ts`) hand back every refusal at once.
 *
 * ## No revenue is booked
 *
 * `createPackageAction` in `_lib/package-actions.ts` writes `LedgerEntry` rows
 * because a package SOLD is money taken for teaching that has not happened.
 * An assignment takes no money, so booking deferred revenue for it would
 * invent income nobody paid. The rate is written on the row so the assignment
 * can be invoiced later; the invoice is what books it.
 */

export type AssignmentActionResult =
  | { ok: true; message: string; assignmentId: string; chatOpened: boolean }
  /** `confirm: "tutor-full"`: resend with `confirmFull=1` once the operator has seen why. */
  | { ok: false; error: string; problems: string[]; confirm?: "tutor-full" };

const PATH = "/admin/accounts";

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a note of at least 8 characters before assigning."
      : "You do not have access to assign a tutor.";
  }
  // By CODE only (P2021/P2022/42P01/42703). Every other failure keeps its own
  // message rather than being mistaken for an unmigrated environment.
  if (isMissingTableError(caught)) {
    return "The package tables are not available on this environment yet, so an assignment cannot be recorded here.";
  }
  return caught instanceof Error ? caught.message : "Could not record the assignment.";
}

/** A date from a form field. `null` for blank, `undefined` for unreadable. */
function dateFrom(form: FormData, key: string): Date | null | undefined {
  const raw = String(form.get(key) ?? "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function text(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

/**
 * A rate or pricing refusal, in words that carry no money.
 *
 * Both come from the pricing contract and can quote the tutor's rate or the
 * package total ("INR 52,000 is above the per-order limit"), which a viewer
 * without `money.rates` must not be shown — not even inside an error.
 */
function withoutMoney(problems: string[], draft: AssignmentDraft): string[] {
  const tutor = draft.tutorName ?? "This tutor";
  return problems.map((line) =>
    line === draft.rateError
      ? `${tutor}'s rate cannot be used for an assignment as it stands. Somebody with finance access has to set or fix it on their profile.`
      : line === draft.quoteError
        ? "This assignment cannot be priced as entered. Check the number of sessions, or ask somebody with finance access to look at the tutor's rate."
        : line,
  );
}

/**
 * Tell both sides, by email and on their bell.
 *
 * An assignment used to reach nobody: the tutor found the student only by
 * opening their roster, and the student never heard who their tutor was. Sent
 * after the assignment is on disk, and never throws — a bounced email must not
 * undo a recorded assignment. Returns the sentence the operator is shown, so a
 * send that did not go is said rather than assumed.
 */
async function tellBothSides(input: {
  studentId: string;
  studentName: string;
  tutorName: string;
  tutorUserId: string | null;
  tutorEmail: string | null;
  subject: string | null;
  sessions: number;
  startsAt: Date;
  expiresAt: Date | null;
}): Promise<string> {
  const base = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");
  const day = (date: Date) =>
    date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
  const period = input.expiresAt ? `from ${day(input.startsAt)} to ${day(input.expiresAt)}` : `from ${day(input.startsAt)}`;
  const what = `${input.sessions} ${input.subject ?? "tuition"} session${input.sessions === 1 ? "" : "s"}, ${period}`;

  const [student, tutorUser] = await Promise.all([
    prisma.user.findUnique({ where: { id: input.studentId }, select: { email: true } }).catch(() => null),
    input.tutorUserId
      ? prisma.user.findUnique({ where: { id: input.tutorUserId }, select: { email: true } }).catch(() => null)
      : null,
  ]);
  // The login address first: it is the inbox the tutor signs in with and reads.
  const tutorEmail = tutorUser?.email || input.tutorEmail;

  const [toStudent, toTutor] = await Promise.all([
    student?.email
      ? sendTemplatedEmail({
          eventType: "package.assigned",
          templateKey: "automation.generic",
          to: student.email,
          variables: {
            heading: `${input.tutorName} is your IB Gram tutor`,
            name: input.studentName,
            body:
              `${input.tutorName} will teach you ${what}. Your tutor will schedule your classes — each one appears on ` +
              `your timetable and you get an email when it is booked. You can message your tutor now.`,
            ctaHref: `${base}/student/messages/`,
            ctaLabel: "Message your tutor",
          },
        })
      : null,
    tutorEmail
      ? sendTemplatedEmail({
          eventType: "package.assigned",
          templateKey: "automation.generic",
          to: tutorEmail,
          variables: {
            heading: `New student: ${input.studentName}`,
            name: input.tutorName,
            body:
              `IB Gram has assigned ${input.studentName} to you: ${what}. Schedule the first class from your ` +
              `dashboard — pick a date and a time, and repeat it weekly if you teach at the same time each week.`,
            ctaHref: `${base}/tutor/schedule/?book=${encodeURIComponent(input.studentId)}`,
            ctaLabel: "Schedule the first class",
          },
        })
      : null,
  ]);

  // The bell, for whoever is already signed in. Best effort, like the emails.
  await prisma.notification
    .createMany({
      data: [
        {
          userId: input.studentId,
          kind: "package.assigned",
          title: `${input.tutorName} is your tutor`,
          body: `${what}. Your tutor will schedule your classes.`,
          href: "/student/messages",
        },
        ...(input.tutorUserId
          ? [
              {
                userId: input.tutorUserId,
                kind: "package.assigned",
                title: `New student: ${input.studentName}`,
                body: `${what}. Schedule the first class.`,
                href: `/tutor/schedule?book=${encodeURIComponent(input.studentId)}`,
                priority: "urgent",
              },
            ]
          : []),
      ],
    })
    .catch((caught: unknown) => console.error("[assign] could not raise the notifications:", caught));

  const said = (who: string, sent: Awaited<ReturnType<typeof sendTemplatedEmail>> | null) =>
    !sent ? `${who} has no email address, so no email went.` : sent.ok ? null : `The email to ${who} did not go (${sent.detail}).`;
  const problems = [said(input.studentName, toStudent), said(input.tutorName, toTutor)].filter(Boolean);
  return problems.length ? ` ${problems.join(" ")}` : " Both of them have been emailed.";
}

export async function assignTutorAction(form: FormData): Promise<AssignmentActionResult> {
  try {
    /**
     * The note IS the reason.
     *
     * Asking for a note on the row and then a separate "reason" in a dialog
     * gets the same sentence typed twice, badly, and the two then disagree on
     * the audit entry. One sentence, stored on `TuitionPackage.assignmentNote`
     * and written onto the `AuditLog` row by `mutateAs`.
     */
    const note = text(form, "assignmentNote");
    const ctx = await requireConfirmed("students.edit", note);
    // The rate is finance. Without money.rates an assignment is still made —
    // at the tutor's own rate, priced here — but nothing it says back names a
    // price, and setting one by hand is refused.
    const mayRate = ctx.capabilities.has("money.rates");
    if (!mayRate && text(form, "ratePerSession")) {
      return {
        ok: false,
        error:
          "Only staff with finance access can set the rate on an assignment. Leave it blank and the tutor's own rate is used.",
        problems: [],
      };
    }

    const studentId = text(form, "studentId");
    const tutorId = text(form, "tutorId");

    const startsAt = dateFrom(form, "startsAt");
    if (startsAt === undefined) {
      return { ok: false, error: "That start date could not be read.", problems: [] };
    }

    const [studentRow, tutorRow] = await Promise.all([
      studentId
        ? prisma.user.findFirst({
            where: { id: studentId, deletedAt: null, accountType: "student" },
            // Named columns only: a `select`-less User read carries passwordHash.
            select: { id: true, firstName: true, lastName: true, username: true },
          })
        : null,
      tutorId
        ? prisma.tutor.findFirst({
            where: { id: tutorId, deletedAt: null },
            select: {
              id: true,
              userId: true,
              displayName: true,
              email: true,
              status: true,
              approved: true,
              hourlyRate: true,
              currency: true,
              acceptingStudents: true,
            },
          })
        : null,
    ]);

    if (studentId && !studentRow) {
      return { ok: false, error: "That student account was not found.", problems: [] };
    }
    if (tutorId && !tutorRow) {
      return { ok: false, error: "That tutor profile was not found.", problems: [] };
    }
    // As the demo and payment lists: either side's place puts the pair in territory.
    if (studentRow && tutorRow && !(await inTerritory(ctx, "account", studentRow.id)) && !(await inTerritory(ctx, "tutor", tutorRow.id))) {
      return { ok: false, error: "That student account was not found.", problems: [] };
    }

    const tutor: AssignmentTutor | null = tutorRow
      ? {
          id: tutorRow.id,
          userId: tutorRow.userId,
          name: tutorRow.displayName,
          status: tutorRow.status,
          approved: tutorRow.approved,
          // Decimal -> string once, here at the loader. Never Number().
          hourlyRate: tutorRow.hourlyRate === null ? null : tutorRow.hourlyRate.toString(),
          currency: tutorRow.currency,
        }
      : null;

    const draft = assignmentDraft({
      student: studentRow
        ? {
            id: studentRow.id,
            name:
              [studentRow.firstName, studentRow.lastName].filter(Boolean).join(" ").trim() ||
              studentRow.username,
          }
        : null,
      tutor,
      subject: text(form, "subject"),
      planId: text(form, "planId") || null,
      sessions: text(form, "sessions"),
      validDays: text(form, "validDays"),
      ratePerSession: text(form, "ratePerSession") || null,
      startsAt: startsAt ?? new Date(),
      assignedById: ctx.userId,
      assignmentNote: note,
    });

    const found = assignmentProblems(draft);
    const problems = mayRate ? found : withoutMoney(found, draft);
    if (problems.length > 0) {
      return {
        ok: false,
        error:
          problems.length === 1
            ? problems[0]!
            : `This assignment cannot be recorded yet — ${problems.length} things need fixing.`,
        problems,
      };
    }

    /**
     * "I'm full" stops the open feed and student self-routing; ops assigning by
     * hand is the one route left, so it stops here too until the operator says
     * they know. Not a refusal: a tutor may well agree to one more student.
     */
    const tutorFull = tutorRow?.acceptingStudents === false;
    if (tutorFull && text(form, "confirmFull") !== "1") {
      return {
        ok: false,
        error: `${tutorRow?.displayName ?? "This tutor"} has marked themselves full and is not taking new students. Assign anyway only if they agreed to this one.`,
        problems: [],
        confirm: "tutor-full",
      };
    }

    const { row } = draft;
    const summary = assignmentSummary(draft);

    const created = await mutateAs(ctx, {
      action: "package.assign",
      entityType: "TuitionPackage",
      // Annotated: unannotated, it is inferred before `run` and makes `created` unknown.
      entityId: (pkg: { id: string }) => pkg.id,
      reason: note,
      metadata: {
        studentId: row.studentId,
        tutorId: row.tutorId,
        planId: draft.plan?.id ?? "custom",
        sessionsTotal: row.sessionsTotal,
        ratePerSession: row.ratePerSession,
        currency: row.currency,
        total: draft.quote?.total ?? null,
        validDays: draft.validDays,
        summary,
        // Recorded only when it was overridden, so the trail shows who chose to.
        ...(tutorFull ? { tutorMarkedFull: true } : {}),
      },
      run: async (tx) =>
        tx.tuitionPackage.create({
          data: {
            studentId: row.studentId,
            tutorId: row.tutorId,
            subject: row.subject,
            sessionsTotal: row.sessionsTotal,
            ratePerSession: row.ratePerSession,
            currency: row.currency,
            status: row.status,
            startsAt: row.startsAt,
            expiresAt: row.expiresAt,
            assignedById: row.assignedById,
            assignedAt: row.assignedAt,
            assignmentNote: row.assignmentNote,
          },
          select: { id: true },
        }),
    });

    /**
     * The thread, after the assignment is safely on disk.
     *
     * `openConversation` runs its own upsert on the base client, so it cannot
     * share the audited transaction — the same reason the pairing route calls
     * it outside `mutateAs`. A chat that fails to open must not roll back a
     * recorded assignment: the assignment is the durable fact, the thread is a
     * convenience that can be opened again from the pairing panel below.
     */
    let chatOpened = false;
    if (tutor?.userId && row.studentId) {
      try {
        await openConversation(row.studentId, tutor.userId, true);
        chatOpened = true;
      } catch {
        chatOpened = false;
      }
    }

    // Never fails the assignment: it is already recorded, and saying "could not
    // record" now would have the operator assign the tutor a second time.
    const emailLine = row.studentId
      ? await tellBothSides({
          studentId: row.studentId,
          studentName: draft.studentName ?? "Your student",
          tutorName: draft.tutorName ?? tutorRow?.displayName ?? "Your tutor",
          tutorUserId: tutor?.userId ?? null,
          tutorEmail: tutorRow?.email ?? null,
          subject: row.subject,
          sessions: row.sessionsTotal,
          startsAt: row.startsAt,
          expiresAt: row.expiresAt,
        }).catch((caught: unknown) => {
          console.error("[assign] could not email the assignment:", caught);
          return " The emails to the student and the tutor could not be sent.";
        })
      : "";

    revalidatePath(PATH);

    const chatLine = tutor?.userId
      ? chatOpened
        ? " Their permanent chat is open."
        : " Their chat could not be opened — use the pairing panel to try again."
      : ` ${tutor?.name ?? "The tutor"} has no login yet, so no chat was opened.`;

    // The summary names the rate and the total, so a viewer without
    // money.rates is told what was assigned and not what it costs.
    const told = mayRate
      ? summary
      : `${draft.tutorName ?? "The tutor"} assigned to ${draft.studentName ?? "the student"}: ` +
        `${row.sessionsTotal} session${row.sessionsTotal === 1 ? "" : "s"} at their own rate.`;
    return { ok: true, message: `${told}${chatLine}${emailLine}`, assignmentId: created.id, chatOpened };
  } catch (caught) {
    return { ok: false, error: describe(caught), problems: [] };
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { inZone, safeZone } from "@/lib/sessions/timezone";
import { exceptionProblem, type AvailabilityException } from "@/lib/tutor/availability";

import { isNotMigrated, tutorScope } from "./t3-data";

/**
 * One-day changes to the weekly grid: `TutorAvailabilityException`.
 *
 * An `open` change replaces that date's grid ("this Saturday, 09:00-11:00");
 * a `closed` one cuts hours out of it. `windowsOn` applies both, so what is
 * saved here is what the preview, the proposal check and a family's booking
 * all read.
 *
 * The table's CHECKs are restated below as sentences, so a bad form is refused
 * in words before it can reach Postgres as a raw constraint error.
 */

type Result = { ok: true; message: string } | { ok: false; error: string };

/** A refusal raised inside a transaction, to roll it back. */
class Refused extends Error {}

/** The CHECK's own pattern: zero-padded, so "09:00" < "10:00" holds as text. */
const TIME = /^(([01]\d|2[0-3]):[0-5]\d)?$/;

const changeSchema = z.object({
  date: z
    .string({ message: "Pick a date." })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
  kind: z.enum(["open", "closed"], { message: "Say whether you are teaching or away that day." }),
  startTime: z
    .string({ message: "A time must be text." })
    .trim()
    .regex(TIME, "Give the time as HH:MM on a 24-hour clock, or leave it blank."),
  endTime: z
    .string({ message: "A time must be text." })
    .trim()
    .regex(TIME, "Give the time as HH:MM on a 24-hour clock, or leave it blank."),
  timezone: z.string({ message: "Which timezone is this in?" }).trim().min(1, "Which timezone is this in?"),
  note: z.string({ message: "A note must be text." }).trim().max(120, "Keep the note under 120 characters."),
});

function describe(caught: unknown): string {
  if (caught instanceof Refused) return caught.message;
  if (isNotMigrated(caught)) {
    return "One-day changes are not switched on in this environment yet — the migration has not run.";
  }
  // Never the raw message: past the checks above, it is a database error.
  return "That change could not be saved. Try again in a moment.";
}

export async function saveAvailabilityExceptionAction(form: FormData): Promise<Result> {
  const parsed = changeSchema.safeParse({
    date: form.get("date") ?? "",
    kind: form.get("kind") ?? "",
    startTime: form.get("startTime") ?? "",
    endTime: form.get("endTime") ?? "",
    timezone: form.get("timezone") ?? "",
    note: form.get("note") ?? "",
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const input = parsed.data;

  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "You are not signed in as a tutor." };

  const zone = safeZone(input.timezone);
  const change: AvailabilityException = {
    id: "",
    date: input.date,
    kind: input.kind,
    startTime: input.startTime || null,
    endTime: input.endTime || null,
    timezone: zone,
  };
  // The rule `windowsOn` was written against, so a change that saves is one it
  // applies the way the tutor meant.
  const problem = exceptionProblem(change);
  if (problem) return { ok: false, error: problem };
  if (input.date < inZone(new Date(), zone).date) {
    return { ok: false, error: "That date has passed. Pick today or a later one." };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const saved = await tx.tutorAvailabilityException.create({
        data: {
          tutorId: scope.tutorId,
          date: new Date(`${input.date}T00:00:00.000Z`),
          kind: change.kind,
          startTime: change.startTime,
          endTime: change.endTime,
          timezone: zone,
          note: input.note || null,
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          actorId: scope.userId,
          action: "tutor.availability_change_saved",
          entityType: "TutorAvailabilityException",
          entityId: saved.id,
          afterJson: { date: input.date, kind: change.kind, startTime: change.startTime, endTime: change.endTime },
          metadata: { by: "tutor" },
        },
      });
    });
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }

  revalidatePath("/tutor/availability");
  return {
    ok: true,
    message:
      change.kind === "open"
        ? `Saved. On ${input.date} students can book ${change.startTime}–${change.endTime} instead of your usual hours.`
        : `Saved. ${change.startTime ? `${change.startTime}–${change.endTime}` : "The whole day"} on ${input.date} is no longer bookable.`,
  };
}

export async function removeAvailabilityExceptionAction(form: FormData): Promise<Result> {
  const id = String(form.get("changeId") ?? "").trim();
  if (!id) return { ok: false, error: "Which change?" };

  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "You are not signed in as a tutor." };

  try {
    await prisma.$transaction(async (tx) => {
      // Scoped by tutor as well as id, so another tutor's id in the form reads
      // as gone rather than as forbidden.
      const removed = await tx.tutorAvailabilityException.deleteMany({ where: { id, tutorId: scope.tutorId } });
      if (removed.count === 0) throw new Refused("That change is not on your calendar any more.");
      await tx.auditLog.create({
        data: {
          actorId: scope.userId,
          action: "tutor.availability_change_removed",
          entityType: "TutorAvailabilityException",
          entityId: id,
          metadata: { by: "tutor" },
        },
      });
    });
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }

  revalidatePath("/tutor/availability");
  return { ok: true, message: "Removed. That day follows your weekly hours again." };
}

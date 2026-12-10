"use server";

/**
 * Saving the contact window — "don't call before 4pm" (studentplan.md §S6).
 *
 * Validated by `parseContactWindow` before the write, because the database
 * holds the same rules as a CHECK constraint and a CHECK failure would reach
 * the student as a raw Postgres error.
 *
 * Keyed to the session's own id and nothing from the form. A parent who has
 * switched to a child on the Account page is still setting their own window
 * here: the child's record is theirs to read, not to edit.
 */

import { revalidatePath } from "next/cache";

import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { parseContactWindow, type ContactWindowError } from "@/lib/student/contact-window";
import { isMissingSchema } from "@/lib/student/payments";

export type ContactWindowResult = { ok: boolean; message: string };

const REFUSAL: Record<ContactWindowError, string> = {
  incomplete: "Choose both a start and an end time, or remove the window.",
  "bad-time": "Those times could not be read. Please pick them again.",
  "ends-before-start": "The end time has to be later than the start time. A window cannot run past midnight.",
  "bad-zone": "Choose your time zone from the list.",
};

export async function saveContactWindow(_previous: unknown, formData: FormData): Promise<ContactWindowResult> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const parsed =
    formData.get("intent") === "clear"
      ? ({ ok: true, window: null } as const)
      : parseContactWindow({
          from: formData.get("from"),
          until: formData.get("until"),
          timeZone: formData.get("timeZone"),
        });
  if (!parsed.ok) return { ok: false, message: REFUSAL[parsed.error] };
  const chosen = parsed.window;

  try {
    /**
     * `updateMany`, so a student with no profile yet is a count of 0 rather
     * than a thrown P2025. The window lives on `StudentProfile` because that
     * is where the phone number is, and a window with no number behind it
     * would be a preference nobody can act on.
     */
    const saved = await prisma.studentProfile.updateMany({
      where: { userId: user.id },
      data: {
        contactFrom: chosen?.from ?? null,
        contactUntil: chosen?.until ?? null,
        contactTimezone: chosen?.timeZone ?? null,
      },
    });
    if (saved.count === 0) {
      return { ok: false, message: "Add your phone number on your profile first. The window is kept with it." };
    }
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, message: "Calling preferences are not switched on yet. Please message the team." };
    }
    return { ok: false, message: "We could not save that. Please try again." };
  }

  revalidatePath("/student/account");
  return chosen
    ? { ok: true, message: `Saved. We will only phone between ${chosen.from} and ${chosen.until}, your time.` }
    : { ok: true, message: "Removed. We may phone at any reasonable hour." };
}

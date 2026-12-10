"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { columnReady } from "@/lib/admin/schema-ready";
import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { LANGUAGE_CODES, languageLabel } from "@/lib/student/languages";

export type PreferenceResult = { ok: true; message: string } | { ok: false; error: string };

const languageSchema = z.object({
  language: z.enum(LANGUAGE_CODES, { message: "Choose a language from the list." }),
});

/** The signed-in account's language. Never a child's: keyed to the session only. */
export async function setPreferredLanguage(_previous: unknown, form: FormData): Promise<PreferenceResult> {
  const user = await getStudentUser().catch(() => null);
  if (!user) return { ok: false, error: "Please sign in again." };

  const parsed = languageSchema.safeParse({ language: form.get("language") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Choose a language from the list." };
  if (!(await columnReady("User", "preferredLanguage"))) {
    return { ok: false, error: "Language choice is not switched on yet. Please try again later." };
  }

  try {
    await prisma.user.update({ where: { id: user.id }, data: { preferredLanguage: parsed.data.language } });
  } catch {
    return { ok: false, error: "We could not save that. Please try again." };
  }
  revalidatePath("/student/account");
  return { ok: true, message: `Saved: ${languageLabel(parsed.data.language)}.` };
}

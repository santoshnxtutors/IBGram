"use server";

import { revalidatePath } from "next/cache";

import { getServerUser, isViewingAs } from "@/lib/auth/server";
import { saveZone, type ZoneSource } from "@/lib/sessions/student-zones";
import { isValidTimeZone } from "@/lib/sessions/timezone";

export type ZoneResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Save the signed-in person's time zone: read from their browser on the
 * dashboard ("device"), or picked on their account page ("chosen").
 *
 * Always the session's own account. Never while staff are viewing as someone:
 * the staff member's browser is not where the family is.
 */
export async function saveMyTimezone(zone: string, source: ZoneSource): Promise<ZoneResult> {
  const picked = typeof zone === "string" ? zone.trim() : "";
  if (!isValidTimeZone(picked)) return { ok: false, error: "Pick a time zone from the list." };
  const how: ZoneSource = source === "chosen" ? "chosen" : "device";

  if (await isViewingAs()) return { ok: false, error: "Time zones are not changed while viewing as someone." };
  const user = await getServerUser().catch(() => null);
  if (!user) return { ok: false, error: "Please sign in again." };

  if (!(await saveZone(user.id, picked, how))) {
    return { ok: false, error: "We could not save that. Please try again in a minute." };
  }
  if (how === "chosen") {
    revalidatePath("/student/account");
    revalidatePath("/tutor/settings");
    revalidatePath("/tutor/schedule");
  }
  return { ok: true, message: `Saved. Times are shown in ${picked.replace(/_/g, " ")}.` };
}

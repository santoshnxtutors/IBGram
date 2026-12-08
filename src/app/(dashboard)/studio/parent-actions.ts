"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { perKeyLimit } from "@/lib/rate-limit";
import { loginPath } from "@/lib/return-to";
import { seatParent } from "@/lib/studio/parent-seat";

/** A parent presses this a handful of times a week; this only stops a loop. */
const tooMany = perKeyLimit(20, 10 * 60_000);

const schema = z.object({
  sessionId: z
    .string({ message: "Choose a class to sit in on." })
    .trim()
    .min(1, { message: "Choose a class to sit in on." })
    .max(64, { message: "That class could not be found." }),
});

/**
 * "Sit in" on the parent portal: a seat in the child's class, then the class.
 *
 * Every outcome goes to the classroom's own door, which already says the
 * right sentence: not open yet, waiting for the tutor to let you in, or "this
 * class is not on your timetable" for a seat the family rules refused
 * (`seatParent`). A second page of refusals here would be a second wording of
 * the same rules.
 */
export async function sitInAsParentAction(form: FormData): Promise<void> {
  const parsed = schema.safeParse({ sessionId: form.get("sessionId") });
  if (!parsed.success) redirect("/parent/");
  const { sessionId } = parsed.data;
  const studio = `/studio/${encodeURIComponent(sessionId)}/`;

  const user = await getServerUser();
  if (!user) redirect(loginPath("/parent/"));
  if (tooMany(user.id)) redirect(studio);

  await seatParent(sessionId, user.id);
  redirect(studio);
}

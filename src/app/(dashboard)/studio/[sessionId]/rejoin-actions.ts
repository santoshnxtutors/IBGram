"use server";

import { redirect } from "next/navigation";

import { getServerUser } from "@/lib/auth/server";
import { loginPath } from "@/lib/return-to";
import { joinStudio } from "@/lib/studio/join";

/**
 * A fresh join token for a classroom page that is already open.
 *
 * `page.tsx` mints one per render and it lives `TOKEN_TTL_SECONDS`. While the
 * room is connected LiveKit keeps itself going on tokens the SFU refreshes
 * over the signal socket, but two moments need one only the server can mint:
 * "Go in" pressed after the pre-flight sat open past the page's token, and a
 * drop LiveKit gave up on — which it does at once when the token it holds has
 * expired ("could not reconnect, token might be expired").
 *
 * It re-runs the same `joinStudio` the page runs, so a rejoin is decided by
 * the code that decided the first join, counted as a rejoin (`rejoinCount`)
 * rather than a second person, and refused with the sentence the page would
 * have shown. `sessionId` is a claim like any action argument; `joinStudio`
 * checks it against the caller's own participant row, read from the session.
 */
export async function rejoinStudioAction({ sessionId }: { sessionId: string }) {
  const user = await getServerUser();
  // Signed out mid-lesson: the same door the page sends them through, and back
  // here afterwards. Retrying a token for nobody would loop for two minutes.
  // `loginPath`, because the login page reads `?returnTo=` and nothing reads
  // `?next=`; it also drops a path built from a bad `sessionId` claim.
  if (!user?.id) redirect(loginPath(`/studio/${sessionId}/`));

  const result = await joinStudio(sessionId, user.id);
  if (!result.ok) return { ok: false as const, reason: result.reason, message: result.message };
  return { ok: true as const, token: result.token, url: result.url };
}

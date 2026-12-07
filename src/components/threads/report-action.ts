"use server";

import { getServerUser } from "@/lib/auth/server";
import { fileReport, type ReportResult } from "@/lib/chat/safety";

/**
 * The report dialog's door to the server.
 *
 * The reporter is read from the session cookie and never from the request, so
 * the only ids the browser can name are the message and the reason. Who may
 * report that message is decided in `fileReport`, which re-checks it against
 * the conversation rather than trusting that the dialog was only offered where
 * it should have been.
 */
export async function reportMessageAction(input: {
  messageId: string;
  reason: string | null;
  note: string;
  block: boolean;
}): Promise<ReportResult> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Sign in again to report this message." };
  return fileReport(user.id, input);
}

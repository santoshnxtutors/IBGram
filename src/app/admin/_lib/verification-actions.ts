"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, isMissingTableError } from "./access";
import { AuditRequiredError } from "./audit";
import { MIN_DECISION_REASON, VerificationError, decide } from "./verification";

/**
 * The server action behind the three decision buttons.
 *
 * Returns a result object instead of throwing. A thrown error in a server
 * action reaches the browser as an opaque digest in production, so
 * "that document was already approved on 4 November" would arrive as
 * "An error occurred in the Server Components render" and the reviewer would
 * try again against a row that is already decided.
 */

export type DecisionResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

/**
 * Next's own control-flow throws carry a `NEXT_` digest and must keep
 * propagating: `requireCapability` denies by calling `notFound()`, and
 * swallowing that would turn the console's deny-by-404 into a dialog that
 * quietly says "something went wrong".
 */
function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

const DONE: Record<string, string> = {
  approved: "Approved",
  rejected: "Rejected",
  "more-needed": "More information requested",
};

export async function decideVerificationAction(form: FormData): Promise<DecisionResult> {
  const decision = String(form.get("decision") ?? "");

  try {
    const outcome = await decide({
      verificationId: String(form.get("verificationId") ?? ""),
      decision,
      reason: String(form.get("reason") ?? ""),
      // getAll, not get: the strength tags are a checkbox group, so the form
      // carries one entry per ticked box.
      strengthTags: form.getAll("strengthTags").map((value) => String(value)),
      degreeCheck: form.get("degreeCheck") ? String(form.get("degreeCheck")) : null,
    });

    // The desk is server-rendered, so the queue, the counts and the tutor's
    // verified badge only move once the route is re-fetched.
    revalidatePath("/admin/verification");

    // Object.hasOwn: `decision` is a browser-supplied string, and
    // `DONE["__proto__"]` hands back Object.prototype rather than undefined.
    const verb = Object.hasOwn(DONE, decision) ? DONE[decision] : "Recorded";
    const badge = outcome.tutorVerified
      ? `${outcome.tutorName} now shows as verified.`
      : `${outcome.tutorName} is not verified yet${outcome.outstanding.length > 0 ? ` (still to do: ${outcome.outstanding.join(", ")})` : ""}.`;
    const listing = outcome.published
      ? " Profile published."
      : outcome.notPublished
        ? ` Not published: ${outcome.notPublished} The tutor fills these in on their profile page.`
        : outcome.heldInDraft
          ? " Not published: the team moved this profile to draft. Publish it from the tutor's record if it should be live."
          : "";
    return { ok: true, message: `${verb}.${listing} ${badge}` };
  } catch (error) {
    if (isNextControlFlow(error)) throw error;
    if (error instanceof VerificationError) return { ok: false, error: error.message };
    if (error instanceof AuditRequiredError) return { ok: false, error: error.message };
    if (error instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          error.reason === "no-reason"
            ? `Write a reason of at least ${MIN_DECISION_REASON} characters — the tutor is shown it, and it goes on the audit trail.`
            : "You do not have the capability to decide on tutor documents.",
      };
    }
    if (isMissingTableError(error)) {
      return {
        ok: false,
        error: "The verification tables have not been migrated here yet, so no decision can be recorded.",
      };
    }
    console.error("[verification] decision failed", error);
    return { ok: false, error: "That decision did not save. Nothing was changed." };
  }
}

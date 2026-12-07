"use server";

import { AccessDeniedError } from "./access";
import { AuditRequiredError } from "./audit";
import {
  AccountControlError,
  eraseAccount,
  forceSignOut,
  pauseAccount,
  restoreTutor,
  resumeAccount,
  softDeleteTutor,
} from "./account-control";

/**
 * Server actions for the account control strip.
 *
 * Every one returns `{ ok }` or `{ error }`. Unlike `staff-actions.ts`, which
 * rethrows an unexpected failure, nothing here is allowed to throw: these
 * actions sit behind Pause, Delete and Erase, and a thrown server action
 * reaches the browser as an opaque digest — so the operator would be left not
 * knowing whether an *irreversible* erase ran. The real error still goes to
 * the server log, where it is useful, rather than to a dialog that cannot act
 * on it.
 */

export type AccountActionResult = { ok: true; message: string } | { ok: false; error: string };

function describe(caught: unknown): string {
  if (caught instanceof AccountControlError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  // P2002: something took the slug between the pre-check and the write.
  if (typeof caught === "object" && caught !== null && (caught as { code?: string }).code === "P2002") {
    return "That slug is already taken. Reload the record and try again.";
  }
  console.error("[account-actions] unhandled failure", caught);
  return "That did not go through, and nothing was changed. The failure is in the server log — tell whoever is on call.";
}

/**
 * Next signals control flow by throwing an Error carrying a `digest`.
 *
 * Matching on `message === "NEXT_NOT_FOUND"` is what older code does and it is
 * wrong here: Next 16's `notFound()` throws
 * `NEXT_HTTP_ERROR_FALLBACK;404`, so that check never fired and a plain
 * capability denial was being reported as an unexplained crash — and logged as
 * one. Matched on the digest prefix instead, the way Next matches it itself.
 */
function accessFallbackDigest(caught: unknown): string | null {
  if (typeof caught !== "object" || caught === null) return null;
  const digest = (caught as { digest?: unknown }).digest;
  return typeof digest === "string" ? digest : null;
}

async function run(work: () => Promise<string>): Promise<AccountActionResult> {
  try {
    return { ok: true, message: await work() };
  } catch (caught) {
    const digest = accessFallbackDigest(caught);
    if (digest) {
      // A 404/403/401 from the access gate becomes a message, because a dialog
      // cannot render a 404. Any other digest — a `redirect()` — is Next's
      // control flow and has to keep travelling.
      if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
      return { ok: false, error: "You do not have access to do that." };
    }
    return { ok: false, error: describe(caught) };
  }
}

/** Both ids arrive from the browser; a non-string is a malformed request. */
function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AccountControlError(`Missing ${label}. Reload the record and try again.`);
  }
  return value.trim();
}

function reasonOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function pauseAccountAction(input: { tutorId: string }): Promise<AccountActionResult> {
  return run(async () => {
    const result = await pauseAccount({ tutorId: id(input?.tutorId, "tutor") });
    return `Profile paused. It is hidden from the public site until you resume it. (${result.tutorId})`;
  });
}

export async function resumeAccountAction(input: { tutorId: string }): Promise<AccountActionResult> {
  return run(async () => {
    const result = await resumeAccount({ tutorId: id(input?.tutorId, "tutor") });
    return `Profile resumed and visible again. (${result.tutorId})`;
  });
}

export async function forceSignOutAction(input: {
  userId: string;
  reason: string;
}): Promise<AccountActionResult> {
  return run(async () => {
    const result = await forceSignOut({
      userId: id(input?.userId, "account"),
      reason: reasonOf(input?.reason),
    });
    if (result.sessions === 0 && result.refreshTokens === 0) {
      return "There were no live sessions to revoke — they were already signed out.";
    }
    return `Signed out of ${result.sessions} session${result.sessions === 1 ? "" : "s"} and revoked ${
      result.refreshTokens
    } refresh token${result.refreshTokens === 1 ? "" : "s"}.`;
  });
}

export async function softDeleteTutorAction(input: {
  tutorId: string;
  reason: string;
}): Promise<AccountActionResult> {
  return run(async () => {
    const result = await softDeleteTutor({
      tutorId: id(input?.tutorId, "tutor"),
      reason: reasonOf(input?.reason),
    });
    const until = result.lapsesAt.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    });
    const pages =
      result.unpublishedPages > 0
        ? ` ${result.unpublishedPages} landing page${result.unpublishedPages === 1 ? "" : "s"} taken down with it.`
        : "";
    return `Deleted. Restorable until ${until}, and the full record is on the audit row. The slug "${result.slug}" is free again.${pages}`;
  });
}

export async function restoreTutorAction(input: {
  tutorId: string;
  reason: string;
}): Promise<AccountActionResult> {
  return run(async () => {
    const result = await restoreTutor({
      tutorId: id(input?.tutorId, "tutor"),
      reason: reasonOf(input?.reason),
    });
    if (result.pagesUnknown) {
      return `Restored at /tutor/${result.slug}/. The delete's record is no longer on the audit trail, so any landing pages it took down are still drafts — republish them from Tutor Reach.`;
    }
    const pages =
      result.republishedPages > 0
        ? ` ${result.republishedPages} landing page${result.republishedPages === 1 ? "" : "s"} republished.`
        : "";
    return `Restored at /tutor/${result.slug}/. Visibility is exactly what it was before the delete.${pages}`;
  });
}

export async function eraseAccountAction(input: {
  userId: string;
  reason: string;
}): Promise<AccountActionResult> {
  return run(async () => {
    const result = await eraseAccount({
      userId: id(input?.userId, "account"),
      reason: reasonOf(input?.reason),
    });
    const rows = Object.values(result.redacted).reduce((total, count) => total + count, 0);
    return `Erased. ${rows} row${rows === 1 ? "" : "s"} redacted in place; payment and audit records were kept and still point at this account.`;
  });
}

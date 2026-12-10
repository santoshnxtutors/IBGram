"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, isMissingTableError } from "./access";
import { AuditRequiredError } from "./audit";
import {
  FamilyError,
  addMember,
  createFamily,
  endMembership,
  inviteParent,
  recordConsent,
  revokeConsent,
  setParentPermissions,
  setPrimaryContact,
} from "./families";

/** "Priya Menon", "Priya Menon and Raj Menon", "A, B and C". */
const NAMES = new Intl.ListFormat("en-GB", { type: "conjunction" });

/**
 * Server actions behind the families screen.
 *
 * Every one returns `{ ok }` or `{ error }` and nothing is allowed to throw,
 * for the same reason `account-actions.ts` does it: a thrown server action
 * reaches the browser as an opaque digest, so the operator who just clicked
 * "Remove from family" would be left not knowing whether it ran. The real
 * failure still goes to the server log, where it is useful.
 */

export type FamilyActionResult = { ok: true; message: string } | { ok: false; error: string };

function describe(caught: unknown): string {
  if (caught instanceof FamilyError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  // The Phase 3 migration has not been applied on every environment yet, so
  // the tables can genuinely be absent. Said plainly rather than logged as a
  // crash, because there is nothing for the operator to fix.
  if (isMissingTableError(caught)) {
    return "Families are not set up on this environment yet — the database migration has not been run.";
  }
  if (typeof caught === "object" && caught !== null) {
    const code = (caught as { code?: string }).code;
    // Something took the email or username between the pre-check and the write.
    if (code === "P2002") return "That email address was just taken. Reload and try again.";
    // The row vanished between the read and the write.
    if (code === "P2025") return "That record changed while you were working on it. Reload and try again.";
  }
  console.error("[family-actions] unhandled failure", caught);
  return "That did not go through, and nothing was changed. The failure is in the server log — tell whoever is on call.";
}

/**
 * Next signals control flow by throwing an Error carrying a `digest`.
 *
 * Matched on the digest prefix, not `message === "NEXT_NOT_FOUND"`: Next 16's
 * `notFound()` throws `NEXT_HTTP_ERROR_FALLBACK;404`, so the message check
 * never fires and a plain capability denial gets reported — and logged — as an
 * unexplained crash.
 */
function accessFallbackDigest(caught: unknown): string | null {
  if (typeof caught !== "object" || caught === null) return null;
  const digest = (caught as { digest?: unknown }).digest;
  return typeof digest === "string" ? digest : null;
}

async function run(work: () => Promise<string>): Promise<FamilyActionResult> {
  try {
    const message = await work();
    // The families list and every student record that shows a household are
    // server-rendered, so a change has to invalidate both or the operator sees
    // their own edit missing until a hard reload.
    revalidatePath("/admin/families");
    revalidatePath("/admin/students", "layout");
    return { ok: true, message };
  } catch (caught) {
    const digest = accessFallbackDigest(caught);
    if (digest) {
      // A 404 from the access gate becomes a message, because a dialog cannot
      // render a 404. Any other digest — a `redirect()` — is Next's own control
      // flow and has to keep travelling.
      if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
      return { ok: false, error: "You do not have access to do that." };
    }
    return { ok: false, error: describe(caught) };
  }
}

/** Every id and value here arrives from the browser; none of it is trusted. */
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function createFamilyAction(input: {
  name: string;
  notes?: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const family = await createFamily({ name: text(input?.name), notes: text(input?.notes) });
    return `Created "${family.name}". Add a parent to make them the primary contact.`;
  });
}

export async function addFamilyMemberAction(input: {
  familyId: string;
  email: string;
  role: string;
  makePrimary?: boolean;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await addMember({
      familyId: text(input?.familyId),
      email: text(input?.email),
      role: text(input?.role),
      makePrimary: input?.makePrimary === true,
    });
    // `addMember` switched these parents' chat off, which nothing else on the
    // screen shows the operator.
    const off = result.permissionsOffFor;
    const switched = off.length
      ? ` Chat with tutors is now off for ${NAMES.format(off)}: it lets a parent read the messages every student in the family exchanges with their tutors, and write to those tutors, so it would have opened ${result.label}'s messages too. You can turn it back on from ${off.length === 1 ? "their row" : "their rows"}.`
      : "";
    return `${result.label} is now in ${result.familyName}.${switched}`;
  });
}

export async function removeFamilyMemberAction(input: {
  familyId: string;
  memberId: string;
  reason: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await endMembership({
      familyId: text(input?.familyId),
      memberId: text(input?.memberId),
      reason: text(input?.reason),
    });
    const payer = result.wasPrimary
      ? " They were the primary contact, so this family has no payer until you set one."
      : "";
    return `${result.label} left the family today. The membership is dated, not deleted, so past payments still make sense.${payer}`;
  });
}

export async function setPrimaryContactAction(input: {
  familyId: string;
  memberId: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await setPrimaryContact({
      familyId: text(input?.familyId),
      memberId: text(input?.memberId),
    });
    return `${result.label} is now the primary contact and pays for this family.`;
  });
}

export async function setParentPermissionsAction(input: {
  familyId: string;
  memberId: string;
  /** The optional scopes, as the student's controls send them: `{ chat: true }`. */
  permissions: Record<string, boolean>;
  reason: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await setParentPermissions({
      familyId: text(input?.familyId),
      memberId: text(input?.memberId),
      permissions: input?.permissions,
      reason: text(input?.reason),
    });
    const students = result.students.length > 0 ? ` (${NAMES.format(result.students)})` : "";
    return `Chat with tutors is now ${result.granted.includes("chat") ? "on" : "off"} for ${result.label}, for every student in ${result.familyName}${students}.`;
  });
}

export async function inviteParentAction(input: {
  familyId: string;
  name: string;
  email: string;
  makePrimary?: boolean;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await inviteParent({
      familyId: text(input?.familyId),
      name: text(input?.name),
      email: text(input?.email),
      makePrimary: input?.makePrimary === true,
    });
    if (result.linkedExisting) {
      return `${result.label} already had an account, so it was linked to this family instead of a new one being created.`;
    }
    // Said out loud when mail is not configured: silently "inviting" somebody
    // who never receives anything is the failure that looks like success.
    return result.emailed
      ? `Invited ${result.label}. Their sign-in details have been emailed.`
      : `Account created for ${result.label}, but the invite email could NOT be sent — SMTP is not configured here. Send them a password reset link instead.`;
  });
}

export async function recordConsentAction(input: {
  kind: string;
  statement: string;
  granted?: boolean;
  familyId?: string;
  userId?: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await recordConsent({
      kind: text(input?.kind),
      statement: text(input?.statement),
      granted: input?.granted !== false,
      familyId: text(input?.familyId) || null,
      userId: text(input?.userId) || null,
    });
    return `Recorded: ${result.label}, with the wording you pasted.`;
  });
}

export async function revokeConsentAction(input: {
  consentId: string;
  reason: string;
}): Promise<FamilyActionResult> {
  return run(async () => {
    const result = await revokeConsent({
      consentId: text(input?.consentId),
      reason: text(input?.reason),
    });
    return `${result.label} withdrawn. The record is kept, dated today.`;
  });
}

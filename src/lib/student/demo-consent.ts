import { z } from "zod";

import type { MinorConsentOutcome } from "./privacy";

/**
 * Phase 14's minor-consent gate on free demo bookings.
 *
 * A student we know is under 18 with no agreement on record is not refused
 * outright any more: the booking sheet asks for a parent or guardian's email
 * and their tick, and the booking records it (a `ConsentRecord` of kind
 * "parent-for-minor" plus `DemoBooking.guardianEmail` / `guardianConsentAt`).
 *
 * A WITHDRAWN or REFUSED agreement is not overridable from the sheet: a parent
 * said no, and a tick typed by the student must not undo that.
 *
 * What the sheet's "record" step writes is a PENDING request, not an
 * agreement: the student typed the address and ticked the box, so the guardian
 * is emailed a single-use link (`guardian-consent.ts`) and the row only says
 * they confirmed once they press it. The free demo still books meanwhile. The
 * row carries no `grantedByUserId`, so neither pending nor confirmed ever
 * clears the paid-package gate (`consentState` in privacy.ts).
 */

export const guardianSchema = z.object({
  guardianEmail: z
    .string({ message: "Enter a parent or guardian's email address." })
    .trim()
    .toLowerCase()
    .max(200, { message: "That email address is too long." })
    .email({ message: "Enter a parent or guardian's email address." }),
  guardianConsent: z.literal(true, { message: "A parent or guardian has to tick the agreement." }),
});

export type DemoConsentStep =
  /** Adult, consent on record, or age unknown (the request path's rule). */
  | { kind: "proceed" }
  /** Under 18, nothing on record: show the guardian fields. */
  | { kind: "ask"; message: string }
  /** A parent said no, or withdrew: no booking from here. */
  | { kind: "refuse"; message: string }
  /** The guardian's agreement arrived with this booking: record it, then book. */
  | { kind: "record"; guardianEmail: string };

export const GUARDIAN_ASK =
  "You are under 18, so a parent or guardian has to agree before a demo is booked. Add their email and ask them to tick the agreement below.";

export function demoConsentStep(
  outcome: MinorConsentOutcome,
  guardian: { guardianEmail?: unknown; guardianConsent?: unknown },
  studentEmail: string | null | undefined,
): DemoConsentStep {
  if (outcome.ok || outcome.code === "AGE_UNKNOWN") return { kind: "proceed" };
  if (outcome.code !== "CONSENT_MISSING") return { kind: "refuse", message: outcome.message };

  const offered = guardian.guardianEmail !== undefined || guardian.guardianConsent !== undefined;
  if (!offered) return { kind: "ask", message: GUARDIAN_ASK };

  const parsed = guardianSchema.safeParse(guardian);
  if (!parsed.success) return { kind: "ask", message: parsed.error.issues[0]?.message ?? GUARDIAN_ASK };
  if (studentEmail && parsed.data.guardianEmail === studentEmail.trim().toLowerCase()) {
    return { kind: "ask", message: "Use your parent or guardian's own email address, not yours." };
  }
  return { kind: "record", guardianEmail: parsed.data.guardianEmail };
}

/** How long a guardian's confirmation link works, counted from the request. */
export const GUARDIAN_LINK_TTL_MS = 7 * 24 * 60 * 60_000;

export type GuardianLinkState = "pending" | "confirmed" | "expired" | "withdrawn";

/** Where a guardian confirmation stands. Confirmed wins over everything else,
 *  so a second press on a used link is answered "already confirmed". */
export function guardianLinkState(
  row: { createdAt: Date; confirmedAt: Date | null; revokedAt: Date | null },
  now: Date,
): GuardianLinkState {
  if (row.confirmedAt) return "confirmed";
  if (row.revokedAt) return "withdrawn";
  return now.getTime() - row.createdAt.getTime() >= GUARDIAN_LINK_TTL_MS ? "expired" : "pending";
}

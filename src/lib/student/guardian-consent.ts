import { createHash, randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { GUARDIAN_LINK_TTL_MS, guardianLinkState, type GuardianLinkState } from "@/lib/student/demo-consent";
import { guardianConsentEmail } from "@/lib/student/parent-invite-email";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";

/**
 * The guardian-email confirmation behind the demo booking sheet (decision of
 * 9 Dec 2026).
 *
 * The token is ParentInvite's pattern — 32 bytes of CSPRNG, base64url, the
 * whole of the credential — but only its sha256 is stored, in
 * `ConsentRecord.confirmTokenHash`. Single use is the conditional write on
 * `confirmedAt: null`; expiry is `createdAt` + 7 days.
 */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";
const REQUESTS_PER_DAY = 5;

export const GUARDIAN_CAP_MESSAGE =
  "We have already emailed a parent or guardian several times today. Ask them to check their inbox, or try again tomorrow.";

export function guardianTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Has this student used today's guardian requests? A count only: `bookDemo`
 * reads it before it judges the slot, to refuse early, and writes the request
 * once the booking is not refused, so a taken hour neither emails the guardian
 * nor spends one. Read on its own it can be stale by the time anything is
 * written; the check that holds is the one `recordGuardianRequest` makes under
 * its lock. Capped per student per day, because `user.verification` mail skips
 * the kill switch and the per-recipient ceilings.
 */
export async function guardianCapReached(
  studentId: string,
  now: Date = new Date(),
  db: Pick<Prisma.TransactionClient, "consentRecord"> = prisma,
): Promise<boolean> {
  const recent = await db.consentRecord.count({
    where: {
      userId: studentId,
      kind: "parent-for-minor",
      confirmTokenHash: { not: null },
      createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60_000) },
    },
  });
  return recent >= REQUESTS_PER_DAY;
}

/**
 * Write the pending request; returns the token for `emailGuardianLink`, or
 * null when today's requests are used and nothing was written.
 *
 * The row is the record that the student claimed a guardian's agreement, and
 * the backend demo-request path reads it. It never satisfies a paid gate (no
 * `grantedByUserId`).
 *
 * `db` must be a transaction, and this opens none of its own: the booking's
 * when the demo is booked, so a booking that rolls back leaves no request
 * behind, otherwise the one `requestGuardianConsent` opens. The count and the
 * insert run under a per-student lock held until that transaction ends.
 * Counted apart, two bookings in parallel both read "four today" and the
 * guardian gets a sixth email.
 */
export async function recordGuardianRequest(
  db: Pick<Prisma.TransactionClient, "consentRecord" | "$executeRaw">,
  input: { studentId: string; guardianEmail: string; now?: Date },
): Promise<string | null> {
  const now = input.now ?? new Date();
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guardian-request:${input.studentId}`}))`;
  if (await guardianCapReached(input.studentId, now, db)) return null;

  const token = randomBytes(32).toString("base64url");
  await db.consentRecord.create({
    data: {
      userId: input.studentId,
      kind: "parent-for-minor",
      granted: true,
      // The words on the sheet, then whose confirmation this waits for.
      statement: `${MINOR_CONSENT_STATEMENT} (Asked for on the demo booking sheet; waiting for ${input.guardianEmail} to confirm from the emailed link.)`,
      confirmTokenHash: guardianTokenHash(token),
      createdAt: now,
    },
  });
  return token;
}

/** Write the request in a transaction of its own, then email the guardian:
 *  for a demo that became a request. `true` when the email went, `null` when
 *  today's requests are used and nothing was written or sent. */
export async function requestGuardianConsent(input: {
  studentId: string;
  studentName: string;
  guardianEmail: string;
  now?: Date;
}): Promise<boolean | null> {
  const token = await prisma.$transaction((tx) => recordGuardianRequest(tx, input));
  return token === null ? null : emailGuardianLink({ ...input, token });
}

/** Email the guardian their link. Send it after the booking commits, never
 *  inside the transaction. The row is the record whether or not it goes. */
export async function emailGuardianLink(input: {
  token: string;
  studentName: string;
  guardianEmail: string;
}): Promise<boolean> {
  const body = guardianConsentEmail({
    // Trailing slash: `trailingSlash: true` 308s the bare path.
    link: `${SITE_URL}/family/consent/${encodeURIComponent(input.token)}/`,
    studentName: input.studentName,
    statement: MINOR_CONSENT_STATEMENT,
  });
  const sent = await sendGuardedEmail({
    eventType: "user.verification",
    to: input.guardianEmail,
    subject: body.subject,
    html: body.html,
    text: body.text,
    templateKey: "guardian-consent",
  }).catch(() => ({ ok: false as const }));

  return sent.ok;
}

/** What the public confirm page shows for a token. `unknown` covers a token we
 *  never issued and one that was copied incompletely. */
export async function guardianLinkFor(token: string, now: Date): Promise<GuardianLinkState | "unknown"> {
  if (!token) return "unknown";
  const row = await prisma.consentRecord.findFirst({
    where: { confirmTokenHash: guardianTokenHash(token) },
    select: { createdAt: true, confirmedAt: true, revokedAt: true },
  });
  return row ? guardianLinkState(row, now) : "unknown";
}

/**
 * Spend the link: the guardian confirms. Idempotent — a second press, a
 * webhook-style retry or two tabs all end at "confirmed" with exactly one
 * write and one audit row, because the stamp is a conditional update.
 */
export async function confirmGuardianConsent(
  token: string,
  origin: { ipAddress: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<GuardianLinkState | "unknown"> {
  if (!token) return "unknown";
  const hash = guardianTokenHash(token);
  const row = await prisma.consentRecord.findFirst({
    where: { confirmTokenHash: hash },
    select: { id: true, userId: true, createdAt: true, confirmedAt: true, revokedAt: true },
  });
  if (!row) return "unknown";
  const state = guardianLinkState(row, now);
  if (state !== "pending") return state;

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.consentRecord.updateMany({
      where: {
        id: row.id,
        confirmedAt: null,
        revokedAt: null,
        createdAt: { gt: new Date(now.getTime() - GUARDIAN_LINK_TTL_MS) },
      },
      data: { confirmedAt: now },
    });
    if (claimed.count === 0) return "confirmed" as const;
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: "consent.guardian_confirmed",
        entityType: "ConsentRecord",
        entityId: row.id,
        afterJson: { studentId: row.userId, kind: "parent-for-minor", confirmedAt: now.toISOString() },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      },
    });
    return "confirmed" as const;
  });
}

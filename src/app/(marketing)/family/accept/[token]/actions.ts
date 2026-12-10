"use server";

/**
 * Accepting a parent invite — the write that turns a link into a membership
 * (studentplan.md §S6).
 *
 * ## Why accepting is a POST and the page is a GET
 *
 * The token is single-use. Gmail, Outlook and every link-preview bot fetch a
 * URL in an email before a human ever clicks it, so a GET that accepted would
 * burn the credential on a scanner and the parent would arrive at "already
 * used". The page reads the invite and asks; this action is what spends it.
 *
 * ## Where the rules live
 *
 * `acceptInvite()` in `family.ts` — every refusal, in its chosen order, and
 * the `FamilyMember` to insert. Nothing is decided here. What is decided here
 * is whose email counts: the acceptor's address is read from the `User` row,
 * never from the session payload or a form field, because the address is the
 * second factor behind the token and a claim is not a factor.
 */

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import {
  acceptInvite,
  type AcceptInviteError,
  type ParentInvite,
  type ParentInviteChannel,
  type ParentPermissionMap,
} from "@/lib/student/family";
import { isMissingSchema } from "@/lib/student/payments";

export type AcceptResult = { ok: boolean; message: string };

/**
 * What a parent reads for each refusal, and what to do about it.
 *
 * `already-used` is the one that earns its wording: the most likely reader of
 * it is the parent who has already accepted, so it points at signing in rather
 * than asking for another link.
 */
const REFUSAL: Record<AcceptInviteError | "no-invite" | "no-account" | "shared-household", string> = {
  "no-invite": "This link is not one of ours, or it has been removed. Ask for a new one.",
  "no-account": "Please sign in again.",
  "bad-invite": "This link is damaged and cannot be used. Ask for a new one.",
  "bad-clock": "Something went wrong at our end. Please try again.",
  "missing-user": "Please sign in again.",
  "already-used":
    "This link has already been used. Sign in with the email it was sent to and the account is there.",
  revoked: "This link was withdrawn. Ask for a new one.",
  expired: "This link has expired. Ask for a new one — they last seven days.",
  "is-the-student": "This is your own account. A parent link is for somebody else to accept.",
  "wrong-recipient":
    "This link was sent to a different email address. Sign in with the address it was sent to, or ask for a new one.",
  "shared-household":
    "This household has more than one student, so only our team can add a parent to it. Please message us and we will set it up.",
};

/**
 * Spend the link.
 *
 * The invite is claimed with a conditional `updateMany` before the membership
 * is written, inside one transaction. Two parents opening the same forwarded
 * link at the same moment both pass `acceptInvite` — it is a pure function
 * looking at a row that was read a moment ago — and `acceptedAt: null` in the
 * `where` is what makes the second one lose. Reading, then writing, then
 * stamping would hand both of them a membership.
 */
export async function acceptParentInvite(_previous: unknown, formData: FormData): Promise<AcceptResult> {
  const token = String(formData.get("token") ?? "").trim();
  if (!token) return { ok: false, message: REFUSAL["no-invite"] };

  const session = await getServerUser();
  if (!session?.id) return { ok: false, message: REFUSAL["no-account"] };

  try {
    const [row, acceptor] = await Promise.all([
      prisma.parentInvite.findUnique({
        where: { token },
        select: {
          id: true,
          token: true,
          familyId: true,
          studentId: true,
          invitedByUserId: true,
          channel: true,
          to: true,
          permissions: true,
          createdAt: true,
          expiresAt: true,
          acceptedAt: true,
          revokedAt: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: session.id },
        // The authoritative address, and a phone only if this account happens
        // to have a student profile carrying one. There is no phone column on
        // `User`, so a phone-channel invite accepted by somebody with no
        // profile fails `wrong-recipient` — which is the honest answer, not a
        // reason to loosen the match.
        select: { id: true, email: true, studentProfile: { select: { phone: true } } },
      }),
    ]);

    if (!row) return { ok: false, message: REFUSAL["no-invite"] };
    if (!acceptor) return { ok: false, message: REFUSAL["no-account"] };
    if (row.channel !== "email" && row.channel !== "phone") {
      return { ok: false, message: REFUSAL["bad-invite"] };
    }
    const channel: ParentInviteChannel = row.channel;

    const invite: ParentInvite = {
      token: row.token,
      familyId: row.familyId,
      studentId: row.studentId,
      invitedByUserId: row.invitedByUserId,
      channel,
      to: row.to,
      /**
       * Straight through from the Json column, cast rather than trusted.
       *
       * The type says "sanitised" because that is what `inviteParent` produces,
       * and what comes back out of a Json column after a week in a table is
       * whatever is in the table. `acceptInvite` re-sanitises before it hands
       * back a membership — that is the whole reason it does — so the cast is
       * safe exactly here and nowhere further down.
       */
      permissions: (row.permissions ?? {}) as ParentPermissionMap,
      createdAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
      acceptedAt: row.acceptedAt?.getTime() ?? null,
      revokedAt: row.revokedAt?.getTime() ?? null,
    };

    const verdict = acceptInvite(
      invite,
      { userId: acceptor.id, email: acceptor.email, phone: acceptor.studentProfile?.phone ?? null },
      new Date(),
    );
    if (!verdict.ok) return { ok: false, message: REFUSAL[verdict.error] };

    const member = verdict.member;
    const at = new Date(verdict.acceptedAt);

    const refused = await prisma.$transaction(async (tx) => {
      // The office's lock on this household (`addMember` in admin/_lib/families.ts),
      // first, so both reads below see what an operator adding a student, or this
      // same account, committed a moment ago: one open membership, and no parent
      // joining over a student who was never asked.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`family:${member.familyId}`}))`;
      /**
       * Not into a household with another student in it. A parent's place is one
       * row for the whole household, so it would cover a student who never sent
       * this link. Read now, not trusted from when the link was sent, because a
       * sibling may have joined since; and before the claim, so the link is not
       * spent on a refusal.
       */
      const present = await tx.familyMember.findMany({
        where: { familyId: member.familyId, leftAt: null },
        select: { userId: true, role: true },
      });
      const studentId = invite.studentId.trim();
      if (present.some((m) => m.userId !== studentId && m.role.trim().toLowerCase() === "student")) {
        return "shared-household" as const;
      }

      const claim = await tx.parentInvite.updateMany({
        /**
         * Every condition that makes a token spendable, in the WHERE itself.
         *
         * `acceptInvite()` already refused an expired link above, so the expiry
         * here is belt and braces — but it is the cheap kind. This token is the
         * whole credential, and the database is the only place a refusal cannot
         * be skipped by a future edit to the pure function.
         */
        where: { id: row.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: at } },
        data: { acceptedAt: at, acceptedByUserId: member.userId },
      });
      if (claim.count === 0) return "already-used" as const;

      /**
       * A membership that is already in force is left exactly as it is.
       *
       * A parent who left and rejoined gets a second row — the schema dates
       * memberships rather than deleting them, so that is the right shape and
       * `membershipState` already reads the current one. But a parent who
       * already has an active row and opens a second invite must not end up
       * with two, because then `permissions` has two answers and the loader
       * picks whichever `find` reaches first.
       */
      const standing = await tx.familyMember.findFirst({
        where: { familyId: member.familyId, userId: member.userId, leftAt: null },
        select: { id: true },
      });
      if (standing) {
        // The newer invite's grants win: it is the more recent statement of
        // what this student wants shared, and it was just accepted.
        await tx.familyMember.update({
          where: { id: standing.id },
          data: { role: member.role, permissions: member.permissions },
        });
        return null;
      }

      await tx.familyMember.create({
        data: {
          familyId: member.familyId,
          userId: member.userId,
          role: member.role,
          isPrimary: member.isPrimary,
          joinedAt: new Date(member.joinedAt),
          // The write that makes `FamilyMember.permissions` mean something: the
          // scopes the student chose when they sent the link, carried onto the
          // membership it creates.
          permissions: member.permissions,
        },
      });
      return null;
    });

    if (refused) return { ok: false, message: REFUSAL[refused] };

    return {
      ok: true,
      message: "You are linked. Open the account to see their classes, attendance and invoices.",
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, message: "Family links are not switched on yet. Please message the team." };
    }
    return { ok: false, message: "We could not accept that link. Please try again, or message the team." };
  }
}

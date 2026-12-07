"use server";

/**
 * Minting and withdrawing a parent invite (studentplan.md §S6).
 *
 * `family.ts` already owns every rule — what a usable address is, what a link
 * carries, how long it lives, and what each stored state means. This file is
 * the seam between those rules and Prisma, plus the one thing a pure module
 * cannot do: generate the token.
 *
 * ## Why the token is minted here and nowhere else
 *
 * `inviteParent()` takes it as an argument on purpose: a pure function with a
 * random number generator inside cannot be tested, and two callers would mint
 * two tokens for one invite. So exactly one line in the codebase calls
 * `randomBytes`, and the row and the email are written from the same string.
 *
 * ## Everything here is re-checked
 *
 * A `"use server"` export is a public POST endpoint, so the form fields are a
 * claim from a browser and not a fact. The household is read with the session's
 * own id, never an id from the arguments, and `inviteParent()` re-validates
 * every field it is handed before a row exists.
 *
 * ## What a failed email does NOT do
 *
 * It does not roll the invite back. `sendGuardedEmail` records its own refusal
 * — suppressed, throttled, kill switch, transport down — and the panel then
 * shows a pending invite that can be revoked and re-sent. Deleting the row on a
 * bounce would leave the student with no trace of what they just did, and the
 * one honest answer to "did it go?" is in `OutboundMessage` either way.
 */

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { sendGuardedEmail } from "@/lib/notifications/send";
import {
  OPTIONAL_PARENT_SCOPES,
  inviteParent,
  type InviteParentError,
  type ParentPermissionMap,
} from "@/lib/student/family";
import { parentInviteEmail } from "@/lib/student/parent-invite-email";
import { isMissingSchema } from "@/lib/student/payments";

const PATH = "/student/account";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

const INVITES_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export type InviteResult = { ok: boolean; message: string };

/**
 * What the student reads for each refusal `inviteParent` can return.
 *
 * Spelled out rather than printed as a code, and each one says what to do next.
 * The four "missing-" cases are our bug and not theirs, so they say so instead
 * of asking a student to fix a field they never filled in.
 */
const INVITE_REFUSAL: Record<InviteParentError, string> = {
  "bad-recipient": "That does not look like an email address we could send to. Please check it.",
  "bad-channel": "We can only send a family link by email at the moment.",
  "missing-token": "We could not create the link. Please try again.",
  "missing-family": "We could not find your household. Please try again.",
  "missing-student": "Please sign in again.",
  "missing-inviter": "Please sign in again.",
  "bad-ttl": "We could not set a deadline on the link. Please try again.",
  "bad-clock": "We could not set a deadline on the link. Please try again.",
};

/**
 * 32 bytes of CSPRNG, base64url.
 *
 * This string IS the credential — §S6 asks for "a passwordless family link for
 * a parent who will not create an account" — so it is sized like one. A short
 * code would be guessable at the rate a link can be fetched, and there is no
 * password behind it to fall back on.
 */
function mintToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * The household this student's invite will attach to, creating one if there is
 * none.
 *
 * Most students are in no family at all until the first parent is invited —
 * `StudentRef.familyId` is nullable for exactly that reason — so "invite a
 * parent" has to be able to be the thing that starts a household. The student
 * is its primary member: they are the account the records belong to.
 *
 * An ACTIVE membership is what counts. A student who left a household has a
 * dated row, and attaching a new invite to it would put a parent into a family
 * the student is no longer in.
 *
 * Null for somebody who is in a household but not as its student. A parent is
 * in the CHILD's household, and an invite attached there let one parent add
 * another, with scopes the child never chose, filed under the parent's id
 * where the child never saw it to withdraw. Only the student invites.
 */
async function householdFor(user: { id: string; firstName: string | null; lastName: string | null }) {
  const memberships = await prisma.familyMember.findMany({
    where: { userId: user.id, leftAt: null },
    select: { familyId: true, role: true },
    orderBy: { joinedAt: "asc" },
  });
  // `role` is free text; family.ts reads "Student" from an import as "student" too.
  const own = memberships.find((member) => member.role.trim().toLowerCase() === "student");
  if (own) return own.familyId;
  if (memberships.length > 0) return null;

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  const family = await prisma.family.create({
    // `Family.name` is required, and the honest default is the student's own
    // name rather than an invented surname. "Household" when there is no name
    // on the account — this file will not guess one.
    data: { name: name ? `${name}'s household` : "Household", primaryContactId: user.id },
    select: { id: true },
  });
  await prisma.familyMember.create({
    data: { familyId: family.id, userId: user.id, role: "student", isPrimary: true },
  });
  return family.id;
}

/**
 * Invite a parent to this student's account.
 *
 * Email only, deliberately. `family.ts` models a phone channel and matches it
 * across the country code, because that is the rule a passwordless link needs
 * the day an SMS transport exists — and there is no SMS transport in this
 * codebase today. Offering a phone field that silently sends nothing is worse
 * than not offering it.
 */
export async function sendParentInvite(_previous: unknown, formData: FormData): Promise<InviteResult> {
  const user = await getServerUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const to = String(formData.get("to") ?? "");
  /**
   * Only the optional scopes are read from the form.
   *
   * Classes, attendance and money are promoted for any linked parent, so a
   * checkbox for them would be a control that cannot be switched off — and
   * `sanitiseParentPermissions` would drop a stored `money: false` anyway. The
   * form offers exactly what the student actually decides.
   */
  const permissions: ParentPermissionMap = Object.fromEntries(
    OPTIONAL_PARENT_SCOPES.filter((scope) => formData.get(scope) === "on").map((scope) => [scope, true] as const),
  );

  try {
    const self = await prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!self) return { ok: false, message: "Please sign in again." };

    /**
     * A cap per sender, before any row or email. The invite goes out as
     * `user.verification`, which the guard treats as transactional: no kill
     * switch, no per-recipient ceiling. Without this it was a relay any
     * account could point at any address, its own name in the subject, until
     * the platform-wide hourly ceiling queued everybody's receipts behind it.
     */
    const sentToday = await prisma.parentInvite.count({
      where: { invitedByUserId: user.id, createdAt: { gte: new Date(Date.now() - DAY_MS) } },
    });
    if (sentToday >= INVITES_PER_DAY) {
      return {
        ok: false,
        message: `You have sent ${INVITES_PER_DAY} invites in the last day. Try again tomorrow, or message the team.`,
      };
    }

    const familyId = await householdFor(self);
    if (!familyId) return { ok: false, message: "Only the student can invite a parent. Message us to add one." };

    const minted = inviteParent(
      {
        token: mintToken(),
        familyId,
        studentId: user.id,
        invitedByUserId: user.id,
        channel: "email",
        to,
        permissions,
      },
      new Date(),
    );
    if (!minted.ok) return { ok: false, message: INVITE_REFUSAL[minted.error] };

    const invite = minted.invite;

    // A second live link to the same address is a second credential for one
    // relationship, and the older one stays valid until its own deadline.
    // Withdrawn rather than deleted: the row is the record that it was sent.
    await prisma.parentInvite.updateMany({
      where: { studentId: user.id, to: invite.to, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date(invite.createdAt), revokedReason: "replaced-by-a-newer-invite" },
    });

    await prisma.parentInvite.create({
      data: {
        token: invite.token,
        familyId: invite.familyId,
        studentId: invite.studentId,
        invitedByUserId: invite.invitedByUserId,
        channel: invite.channel,
        to: invite.to,
        permissions: invite.permissions,
        expiresAt: new Date(invite.expiresAt),
      },
    });

    const studentName = [self.firstName, self.lastName].filter(Boolean).join(" ").trim();
    const body = parentInviteEmail({
      /**
       * The token goes into this URL and nowhere else — never back to the page
       * that asked for it. The student does not need it, and a page that holds
       * a credential is a page that can leak one.
       *
       * The trailing slash is not cosmetic: `trailingSlash: true` in
       * next.config.ts means the bare path answers 308, and a redirect in the
       * middle of a one-shot link is one more hop for a mail client to follow
       * on the recipient's behalf.
       */
      link: `${SITE_URL}/family/accept/${encodeURIComponent(invite.token)}/`,
      studentName,
      sharesChat: invite.permissions.chat === true,
    });

    const sent = await sendGuardedEmail({
      /**
       * `user.verification` rather than `access.granted`.
       *
       * The link is a verification credential — it proves the holder reads that
       * inbox, and nothing is granted until it is opened. `access.granted` is
       * the notice that the membership now exists, and it is not transactional,
       * so an invite sent under it would be silently dropped by the kill switch
       * or the hourly ceiling and the parent would simply never get their link.
       */
      eventType: "user.verification",
      to: invite.to,
      subject: body.subject,
      html: body.html,
      text: body.text,
      templateKey: "parent-invite",
    });

    revalidatePath(PATH);

    if (!sent.ok) {
      // The invite exists and is listed as pending, so this is recoverable by
      // revoking and re-sending — which is what the sentence has to say.
      return {
        ok: false,
        message: `We saved the invite for ${invite.to} but could not email it. Withdraw it and try again, or message the team.`,
      };
    }

    return { ok: true, message: `We have emailed ${invite.to} a link. It works once and expires in 7 days.` };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, message: "Family invites are not switched on for this account yet." };
    }
    return { ok: false, message: "We could not send that invite. Please try again, or message the team." };
  }
}

/**
 * Withdraw an invite that has not been used.
 *
 * `acceptedAt: null` in the `where` is the whole guard: a link that has already
 * been accepted is a membership now, and "revoke" on this panel must not read
 * as "remove a parent who is already in the household". Removing a member is
 * dating their `FamilyMember` row, which is a different action with a different
 * sentence and is not this one.
 */
export async function revokeParentInvite(_previous: unknown, formData: FormData): Promise<InviteResult> {
  const user = await getServerUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const id = String(formData.get("inviteId") ?? "").trim();
  if (!id) return { ok: false, message: "We could not tell which invite that was." };

  try {
    const withdrawn = await prisma.parentInvite.updateMany({
      // Scoped to the signed-in account, on either side of the invite: the
      // student it is about, or the person who sent it. An id from a form can
      // name any row in the table; this is what stops it naming somebody else's.
      where: {
        id,
        acceptedAt: null,
        revokedAt: null,
        OR: [{ studentId: user.id }, { invitedByUserId: user.id }],
      },
      data: { revokedAt: new Date(), revokedReason: "withdrawn-by-the-student" },
    });

    revalidatePath(PATH);

    if (withdrawn.count === 0) {
      // Either it was never theirs, or it has been used or withdrawn since the
      // page was drawn. One sentence for all of them: telling an unrelated
      // visitor which of those it was would confirm the invite exists.
      return { ok: false, message: "That invite is no longer open to withdraw." };
    }

    return { ok: true, message: "The link will not work any more." };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, message: "Family invites are not switched on for this account yet." };
    }
    return { ok: false, message: "We could not withdraw that invite. Please try again." };
  }
}

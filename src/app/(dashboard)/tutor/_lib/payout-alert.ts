import "server-only";

import { prisma } from "@/lib/db";
import { emailLayout } from "@/lib/mail";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { notifyUsers } from "@/lib/notify/user";

/**
 * Tell a tutor their payout destination changed: in the app, and by email.
 *
 * The alert is the control. If the tutor did not make the change, somebody
 * with their login did, and the next payout goes to that person — so the
 * owner hears about it in the inbox they signed up with, not only on a page
 * the other person is looking at.
 *
 * Called after the change and its audit row have committed, and best-effort:
 * both helpers already never throw, and a failed alert must not report a saved
 * change as unsaved. `auditId` keys the in-app notice, so each change gets its
 * own (the dedup is on kind + subject).
 */
export async function alertPayoutChange(input: { userId: string | null; auditId: string; summary: string }): Promise<void> {
  // `Tutor.userId` is nullable (an operator-made profile with no login): nobody to tell.
  if (!input.userId) return;
  const title = "Your payout details changed";
  const body = `${input.summary} If you did not make this change, message the IBGram team before the next payout.`;

  await notifyUsers(
    {
      kind: "tutor.payout_destination_changed",
      title,
      body,
      href: "/tutor/payouts/",
      priority: "urgent",
      subjectType: "AuditLog",
      subjectId: input.auditId,
    },
    [input.userId],
  );

  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { email: true } }).catch(() => null);
  if (!user?.email) return;

  const safe = body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await sendGuardedEmail({
    // Transactional in EVENTS (src/lib/notifications/types.ts): exempt from the ceilings and the kill switch.
    eventType: "payout.details_changed",
    to: user.email,
    subject: title,
    templateKey: "tutor.payout_details_changed",
    html: emailLayout(title, `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;">${safe}</p>`),
    text: body,
  });
}

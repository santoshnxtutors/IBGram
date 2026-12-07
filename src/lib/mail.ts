/**
 * Transactional email via Amazon SES (SMTP).
 *
 * Credentials live in .env (SMTP_HOST/PORT/USER/PASS). Sending is best-effort
 * at the call site: a failed send must never roll back the action that
 * triggered it, so callers get a boolean rather than an exception.
 */
import nodemailer from "nodemailer";
import { CONTACT } from "@/lib/contact";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

let transport: nodemailer.Transporter | null = null;

function getTransport(): nodemailer.Transporter | null {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  if (!transport) {
    transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: false, // STARTTLS on 587
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transport;
}

/** Wraps body HTML in the IB Gram shell. Inline styles only — Gmail strips <style>. */
export function emailLayout(heading: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <tr><td style="background:#0f766e;padding:20px 28px;">
    <span style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:.3px;">IB Gram</span>
  </td></tr>
  <tr><td style="padding:28px;">
    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827;">${heading}</h1>
    ${bodyHtml}
  </td></tr>
  <tr><td style="padding:18px 28px;background:#f9fafb;border-top:1px solid #e5e7eb;">
    <p style="margin:0;font-size:12px;line-height:1.6;color:#6b7280;">
      Questions? Reply to this email or write to
      <a href="mailto:${CONTACT.email}" style="color:#0f766e;">${CONTACT.email}</a>.<br>
      <a href="${SITE_URL}" style="color:#6b7280;">ibgram.com</a> &middot; IB &amp; IGCSE tutoring
    </p>
  </td></tr>
</table>
</td></tr></table></body></html>`;
}

export type MailInput = { to: string; subject: string; html: string; text: string };

/**
 * The raw SES transport. **Almost nothing should call this.**
 *
 * It was called `sendMail`, and that name was the whole problem: every email
 * in the product reached for it, so the Phase 7 volume guard — the kill
 * switch, the suppression list, the 5/hour and 15/day per-recipient ceilings,
 * the 500/hour global cap and the `OutboundMessage` trail — protected exactly
 * one send path and nothing else.
 *
 * What that meant in practice: an operator throws the kill switch because SES
 * is bouncing, and chat notifications, demo confirmations, credentials and
 * payment receipts all keep going out. A hard-bounced address stays on the
 * conversation and is re-mailed on every single message, because nothing reads
 * `EmailSuppression`. The email centre, which bills itself as "every message
 * that left the platform", shows none of them. That is precisely the pattern
 * that put this account in the SES sandbox once already.
 *
 * Renaming it is the fix. `sendGuardedEmail` in
 * `src/lib/notifications/send.ts` is the entry point everything should use;
 * it takes an `eventType`, so transactional mail — receipts, credentials,
 * password resets — stays exempt from the ceilings and the kill switch by
 * `isTransactional`, and nothing that should get through stops getting
 * through.
 *
 * The legitimate callers of this raw function are:
 *
 *   1. `src/lib/notifications/send.ts` — the guard itself, after it has
 *      decided and written its trace row.
 *   2. the admin "send me a test" button, which mails a staff member's own
 *      inbox and is how you fix the wording that caused a halt.
 *
 * Anything else should go through the guard. Returns false (and logs) instead
 * of throwing, so a mail outage never breaks signup, booking or an admin
 * action.
 */
export async function sendMailRaw({ to, subject, html, text }: MailInput): Promise<boolean> {
  return (await sendMailWithId({ to, subject, html, text })).ok;
}

/**
 * The same send, returning the provider's message id.
 *
 * The id is what lets a bounce find the message that bounced. SES delivers
 * bounce and complaint notifications carrying the id of the original send, and
 * `src/app/api/webhooks/ses/route.ts` uses it to stamp the right
 * `OutboundMessage` row.
 *
 * Without it the webhook can only match on the recipient's ADDRESS, which is
 * ambiguous the moment somebody has been emailed twice: the fallback has to
 * guess at the newest `sent` row for that address and hope. With the id the
 * match is exact, and a redelivered notification stamps the same row twice
 * instead of walking forward onto a later message that was delivered
 * perfectly.
 *
 * `messageId` comes back from nodemailer in the form `<abc@domain>`. SES's
 * notifications carry it without the angle brackets, so they are stripped here
 * rather than at the three places that would otherwise each have to remember.
 */
export async function sendMailWithId({
  to,
  subject,
  html,
  text,
}: MailInput): Promise<{ ok: boolean; messageId: string | null }> {
  const tx = getTransport();
  if (!tx) {
    console.warn(`[mail] SMTP not configured; skipped "${subject}" to ${to}`);
    return { ok: false, messageId: null };
  }
  try {
    const info = await tx.sendMail({
      from: process.env.MAIL_FROM || `IB Gram <noreply@ibgram.com>`,
      replyTo: process.env.MAIL_REPLY_TO || CONTACT.email,
      to,
      subject,
      text,
      html,
    });

    const raw = typeof info?.messageId === "string" ? info.messageId : "";
    const messageId = raw.replace(/^<|>$/g, "").trim() || null;

    return { ok: true, messageId };
  } catch (error) {
    console.error(`[mail] failed to send "${subject}" to ${to}:`, error);
    return { ok: false, messageId: null };
  }
}

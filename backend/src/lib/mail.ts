/**
 * Transactional email for the backend (Amazon SES over SMTP).
 *
 * Mirrors src/lib/mail.ts on the Next side; kept separate because the two run
 * in different bundles and `shared` is imported by client components.
 * Sends are best-effort: callers get a boolean, never an exception.
 */
import { createDecipheriv } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { getEnv } from "../config/env";
import { logger } from "../config/logger";
import { prisma } from "./prisma";

type Smtp = { host: string; port: number; user: string; pass: string };

let warnedHubUnreadable = false;

/**
 * The integrations hub's `ses` row — host and port in its config, user and
 * pass in its encrypted secrets — or null, and .env is used as before.
 *
 * The web app's rules, so both processes send with the same account: a row
 * that is switched off counts as absent, and every field comes from the row
 * only when it holds host, user and pass (`storedFields` in
 * src/lib/integrations/runtime.ts). It never throws — no key, no row, a blob
 * this key cannot open, a database that did not answer: each means .env.
 *
 * The blob is read in the layout src/lib/integrations/crypto.ts writes —
 * version(1) | iv(12) | tag(16) | AES-256-GCM body — because this bundle
 * cannot import the web app's modules. Read only; nothing here writes one.
 */
async function hubSmtp(): Promise<Smtp | null> {
  const raw = process.env.INTEGRATION_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) return null;

  try {
    const row = await prisma.integration.findUnique({
      where: { key: "ses" },
      select: { config: true, secretsEncrypted: true, status: true },
    });
    if (!row || row.status === "disabled" || !row.secretsEncrypted) return null;

    const blob = Buffer.from(row.secretsEncrypted);
    if (blob.length < 29 || blob[0] !== 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
    decipher.setAuthTag(blob.subarray(13, 29));
    const secrets: unknown = JSON.parse(
      Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]).toString("utf8"),
    );

    const fields = { ...(row.config as Record<string, unknown> | null), ...(secrets as Record<string, unknown>) };
    const field = (name: string) => (typeof fields[name] === "string" ? (fields[name] as string).trim() : "");
    const [host, user, pass] = [field("host"), field("user"), field("pass")];
    if (!host || !user || !pass) return null;
    return { host, port: Number(field("port")) || 587, user, pass };
  } catch (error) {
    if (!warnedHubUnreadable) {
      warnedHubUnreadable = true;
      logger.warn({ err: error }, "the ses integration row could not be read, so .env SMTP_* is in use");
    }
    return null;
  }
}

/** One transport per send, every value from one place: a rotated password is never stuck in a cached one. */
async function getTransport(): Promise<Transporter | null> {
  const env = getEnv();
  const smtp: Smtp | null =
    (await hubSmtp()) ??
    (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS
      ? { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS }
      : null);
  if (!smtp) return null;
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: false, // STARTTLS on 587
    auth: { user: smtp.user, pass: smtp.pass },
  });
}

/** Wraps body HTML in the IB Gram shell. Inline styles only — Gmail strips <style>. */
export function emailLayout(heading: string, bodyHtml: string): string {
  const site = getEnv().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  const support = getEnv().MAIL_REPLY_TO;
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
      <a href="mailto:${support}" style="color:#0f766e;">${support}</a>.<br>
      <a href="${site}" style="color:#6b7280;">ibgram.com</a> &middot; IB &amp; IGCSE tutoring
    </p>
  </td></tr>
</table>
</td></tr></table></body></html>`;
}

export async function sendMail(input: { to: string; subject: string; html: string; text: string }): Promise<boolean> {
  const tx = await getTransport();
  if (!tx) {
    logger.warn({ to: input.to, subject: input.subject }, "SMTP not configured; email skipped");
    return false;
  }
  try {
    const env = getEnv();
    await tx.sendMail({ from: env.MAIL_FROM, replyTo: env.MAIL_REPLY_TO, ...input });
    return true;
  } catch (error) {
    logger.error({ err: error, to: input.to, subject: input.subject }, "email send failed");
    return false;
  }
}

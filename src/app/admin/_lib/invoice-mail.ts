import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { esc } from "@/lib/emails";
import { invoicePdf, type InvoicePdfPayment } from "@/lib/invoice-pdf";
import { emailLayout } from "@/lib/mail";
import { formatMoney } from "@/lib/money/decimal";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { formatDateTime } from "@/lib/payment-options";

import { totalsByCurrency } from "./payments";

/**
 * Emailing paid invoices: the manual "Send invoices" panel and the monthly
 * automatic email share this one path.
 *
 * Customer names, emails and phones leave the console in this mail, so both
 * callers are held to the export bar (`money.view` AND `data.export`) and an
 * ExportLog row is written before anything is sent. The monthly job has no
 * session; its row is attributed to the staff member who switched it on.
 *
 * Each invoice travels as its own PDF, the same sheet the invoice page's
 * download button prints. The mail body carries the note and a summary table
 * with the totals.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// ponytail: one mail with everything attached; split into several mails if ranges ever exceed these.
const CAP = 500;
/** SES refuses a message over 10 MB once base64 has added its third. */
const MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024;

/** A refusal worded for the operator. Anything else is a bug and goes to the log. */
export class InvoiceMailError extends Error {}

export type InvoiceCopy = "user" | "owner";

type InvoiceRow = InvoicePdfPayment & { status: string };

/** Midnight of a calendar day in India, where the books are kept. */
const istDay = (day: string) => new Date(`${day}T00:00:00+05:30`);
const dayLabel = (day: string) =>
  istDay(day).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** "a@x.com, b@y.com" → a checked, de-duplicated list of at most 5. */
export function parseRecipients(raw: unknown): string[] {
  const recipients = [
    ...new Set(
      String(typeof raw === "string" ? raw : "")
        .split(/[,;\s]+/)
        .map((address) => address.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (recipients.length === 0) throw new InvoiceMailError("Enter the email address to send the invoices to.");
  if (recipients.length > 5) throw new InvoiceMailError("Send to at most 5 addresses at once.");
  const bad = recipients.find((address) => address.length > 160 || !EMAIL_RE.test(address));
  if (bad) throw new InvoiceMailError(`"${bad}" does not look like an email address.`);
  return recipients;
}

/**
 * Find every paid invoice from `from` to `to` (IST days, both inclusive), log
 * the export, and mail them. Throws InvoiceMailError for anything the operator
 * can fix; returns who got it and who did not.
 */
export async function sendInvoicePack(input: {
  from: string;
  to: string;
  recipients: string[];
  copy: InvoiceCopy;
  /** The operator's note. Empty means the generated one. */
  message?: string;
  /** Overrides the "1 Nov 2026 – 30 Nov 2026" heading, e.g. "November 2026". */
  label?: string;
  /** Who the ExportLog row names. */
  staffId: string;
  automatic?: boolean;
}): Promise<{ count: number; label: string; sentTo: string[]; misses: string[] }> {
  const { from, to, recipients, copy, staffId } = input;
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new InvoiceMailError("Pick both a From and a To date.");
  if (from > to) throw new InvoiceMailError("The From date is after the To date.");
  const gte = istDay(from);
  const lt = new Date(istDay(to).getTime() + 86_400_000);
  if (Number.isNaN(gte.getTime()) || Number.isNaN(lt.getTime())) throw new InvoiceMailError("That date does not exist.");
  const label = input.label ?? (from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`);

  const range = { gte, lt };
  // Same period rule as the desk: the paid time, or the created time for a row with none.
  const payments: InvoiceRow[] = await prisma.payment.findMany({
    where: { status: "paid", OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
    take: CAP + 1,
    select: {
      orderId: true,
      amount: true,
      currency: true,
      status: true,
      paidAt: true,
      createdAt: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      paymentMethod: true,
      gatewayPaymentId: true,
      bankReference: true,
      note: true,
      tutorName: true,
    },
  });
  if (payments.length === 0) throw new InvoiceMailError(`No paid payments in ${label}, so nothing was sent.`);
  if (payments.length > CAP) throw new InvoiceMailError(`More than ${CAP} invoices in that range. Pick a shorter one.`);

  const mail = await invoiceMail(payments, { copy, message: input.message?.trim() ?? "", label, automatic: input.automatic ?? false });

  // Logged before sending: the record of who sent personal data out must not depend on SMTP succeeding.
  await prisma.exportLog.create({
    data: {
      staffId,
      surface: "payments",
      rowCount: payments.length,
      containsPii: true,
      filters: { kind: input.automatic ? "invoice-email-monthly" : "invoice-email", from, to, copy, recipients },
    },
  });

  const sentTo: string[] = [];
  const misses: string[] = [];
  for (const address of recipients) {
    const sent = await sendGuardedEmail({ eventType: "invoice.issued", templateKey: "admin.invoice_batch", to: address, ...mail });
    if (sent.ok) sentTo.push(address);
    else misses.push(`${address} (${sent.detail})`);
  }
  return { count: payments.length, label, sentTo, misses };
}

/** The one-line outcome both the panel and the monthly job's status show. */
export function describePack(result: { count: number; label: string; sentTo: string[]; misses: string[] }, copy: InvoiceCopy) {
  const what = `${result.count} ${copy} invoice${result.count === 1 ? "" : "s"} for ${result.label}`;
  if (result.sentTo.length === 0) return { ok: false as const, text: `Nothing was sent. ${result.misses.join("; ")}` };
  return {
    ok: true as const,
    text: result.misses.length
      ? `Sent ${what} to ${result.sentTo.join(", ")}. Could not send to ${result.misses.join("; ")}.`
      : `Sent ${what} to ${result.sentTo.join(", ")}.`,
  };
}

/* -------------------------------------------------------------------------- */
/* The monthly automatic email                                                */
/* -------------------------------------------------------------------------- */

const MONTHLY_KEY = "billing.monthly-invoice-email";

export type MonthlyInvoiceSetting = {
  enabled: boolean;
  recipients: string[];
  copy: InvoiceCopy;
  /** The staff member who switched it on; the ExportLog rows name them. */
  savedBy: string;
  /** "YYYY-MM" of the last month mailed (or skipped on purpose). */
  lastSentMonth: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
};

function parseSetting(value: unknown): MonthlyInvoiceSetting | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return {
    enabled: v.enabled === true,
    recipients: Array.isArray(v.recipients) ? v.recipients.filter((r): r is string => typeof r === "string") : [],
    copy: v.copy === "owner" ? "owner" : "user",
    savedBy: typeof v.savedBy === "string" ? v.savedBy : "",
    lastSentMonth: typeof v.lastSentMonth === "string" ? v.lastSentMonth : null,
    lastRunAt: typeof v.lastRunAt === "string" ? v.lastRunAt : null,
    lastResult: typeof v.lastResult === "string" ? v.lastResult : null,
  };
}

/** The calendar month before `now`'s, in India. */
export function previousMonth(now: Date) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const y = ist.getUTCMonth() === 0 ? ist.getUTCFullYear() - 1 : ist.getUTCFullYear();
  const m = ist.getUTCMonth() === 0 ? 12 : ist.getUTCMonth(); // 1–12
  const key = `${y}-${String(m).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    key,
    from: `${key}-01`,
    to: `${key}-${String(lastDay).padStart(2, "0")}`,
    label: new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

/** What the panel shows: the saved setting, and the next automatic send in words. */
export async function readMonthlySetting(now = new Date()) {
  // A settings read that fails must not take the payments desk down with it.
  let setting: MonthlyInvoiceSetting | null = null;
  try {
    setting = parseSetting((await prisma.siteSetting.findUnique({ where: { key: MONTHLY_KEY }, select: { value: true } }))?.value);
  } catch (error) {
    console.error("[invoice-mail] could not read the monthly setting", error);
  }
  // The next 1st is the month after next's previous month: i.e. "this" month gets mailed then.
  const ist = new Date(now.getTime() + 330 * 60_000);
  const nextFirst = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 15));
  const next = previousMonth(nextFirst);
  const nextRun = `1 ${nextFirst.toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" })}, with ${next.label}'s invoices`;
  return { setting, nextRun };
}

/**
 * Save the monthly email. Switching it on marks last month as already done,
 * so the first automatic email is the coming 1st — not an immediate send of a
 * month the operator may already have mailed by hand.
 */
export async function saveMonthlySetting(
  input: { enabled: boolean; recipients: string[]; copy: InvoiceCopy; savedBy: string },
  now = new Date(),
  /** The audit transaction, so the setting and its audit row commit together. */
  db: Prisma.TransactionClient = prisma,
): Promise<{ before: MonthlyInvoiceSetting | null; after: MonthlyInvoiceSetting }> {
  const row = await db.siteSetting.findUnique({ where: { key: MONTHLY_KEY }, select: { value: true } });
  const before = parseSetting(row?.value);
  const prev = previousMonth(now).key;
  const after: MonthlyInvoiceSetting = {
    enabled: input.enabled,
    recipients: input.recipients,
    copy: input.copy,
    savedBy: input.savedBy,
    lastSentMonth: before?.lastSentMonth && before.lastSentMonth >= prev ? before.lastSentMonth : prev,
    lastRunAt: before?.lastRunAt ?? null,
    lastResult: before?.lastResult ?? null,
  };
  await db.siteSetting.upsert({
    where: { key: MONTHLY_KEY },
    create: { key: MONTHLY_KEY, value: after, isPublic: false },
    update: { value: after },
  });
  return { before, after };
}

/**
 * The tick's job: on the 1st (or the first tick after it), mail last month's
 * invoices to the saved addresses. Claimed by a compare-and-swap on the row's
 * updatedAt, so two overlapping ticks cannot both send.
 *
 * ponytail: a failed send is recorded and not retried, so a flapping SMTP
 * cannot mail the accountant ten times; the panel shows the failure and the
 * manual send covers it.
 */
export async function sendMonthlyInvoices(now = new Date()): Promise<{ due: boolean; month?: string; result?: string }> {
  const row = await prisma.siteSetting.findUnique({ where: { key: MONTHLY_KEY }, select: { value: true, updatedAt: true } });
  const setting = parseSetting(row?.value);
  if (!row || !setting?.enabled || setting.recipients.length === 0 || !setting.savedBy) return { due: false };
  const month = previousMonth(now);
  if (setting.lastSentMonth && setting.lastSentMonth >= month.key) return { due: false };

  const claimed = await prisma.siteSetting.updateMany({
    where: { key: MONTHLY_KEY, updatedAt: row.updatedAt },
    data: { value: { ...setting, lastSentMonth: month.key, lastRunAt: now.toISOString(), lastResult: "Sending…" } },
  });
  if (claimed.count === 0) return { due: false };

  let result: string;
  try {
    const pack = await sendInvoicePack({
      from: month.from,
      to: month.to,
      recipients: setting.recipients,
      copy: setting.copy,
      label: month.label,
      staffId: setting.savedBy,
      automatic: true,
    });
    result = describePack(pack, setting.copy).text;
  } catch (error) {
    if (!(error instanceof InvoiceMailError)) console.error("[invoice-mail] monthly send failed", error);
    result = error instanceof InvoiceMailError ? error.message : "The automatic email failed. The error is in the server log.";
  }

  // Re-read so a setting changed while the mail was going out is not overwritten.
  const latest = parseSetting(
    (await prisma.siteSetting.findUnique({ where: { key: MONTHLY_KEY }, select: { value: true } }))?.value,
  );
  await prisma.siteSetting.update({
    where: { key: MONTHLY_KEY },
    data: { value: { ...(latest ?? setting), lastSentMonth: month.key, lastRunAt: now.toISOString(), lastResult: result } },
  });
  return { due: true, month: month.key, result };
}

/* -------------------------------------------------------------------------- */
/* The mail and its PDFs                                                      */
/* -------------------------------------------------------------------------- */

async function invoiceMail(
  payments: InvoiceRow[],
  opts: { copy: InvoiceCopy; message: string; label: string; automatic: boolean },
) {
  const { copy, message, label, automatic } = opts;
  const count = `${payments.length} ${copy} invoice${payments.length === 1 ? "" : "s"}`;
  const totals = totalsByCurrency(payments).map(({ currency, total }) => formatMoney(total, currency));
  const note =
    message ||
    [
      "Hi,",
      "",
      `Please find attached all ${count} for ${label}. Total collected: ${totals.join(" | ")}.`,
      ...(automatic ? ["", "This email is sent automatically on the 1st of every month from the IB Gram admin console."] : []),
    ].join("\n");

  // Named as the invoice page's download button names them.
  const attachments = [];
  let bytes = 0;
  for (const payment of payments) {
    const pdf = Buffer.from(await invoicePdf(payment, copy));
    bytes += pdf.length;
    if (bytes > MAX_ATTACHMENT_BYTES) throw new InvoiceMailError("Too many invoices for one email. Pick a shorter range.");
    attachments.push({
      filename: `IBGram-${copy === "owner" ? "Owner" : "User"}-Invoice-${payment.orderId}.pdf`,
      content: pdf,
      contentType: "application/pdf",
    });
  }

  const cell = "padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:13px;color:#111827;";
  const head = "padding:6px 8px;border-bottom:2px solid #13254a;font-size:12px;color:#6b7280;text-align:left;";
  const html = emailLayout(
    `${esc(count)} · ${esc(label)}`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;">${esc(note).replace(/\r?\n/g, "<br>")}</p>
     <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 16px;">
       <tr><th style="${head}">Invoice no.</th><th style="${head}">Date</th><th style="${head}">Billed to</th><th style="${head}text-align:right;">Amount</th></tr>
       ${payments
         .map(
           (p) =>
             `<tr><td style="${cell}font-family:monospace;">${esc(p.orderId)}</td><td style="${cell}">${esc(formatDateTime(p.paidAt ?? p.createdAt))}</td><td style="${cell}">${esc(p.customerName)}</td><td style="${cell}text-align:right;white-space:nowrap;">${esc(formatMoney(String(p.amount), p.currency))}</td></tr>`,
         )
         .join("")}
       <tr><td colspan="3" style="padding:10px 8px;font-size:14px;font-weight:700;color:#111827;">Total</td><td style="padding:10px 8px;font-size:14px;font-weight:700;color:#111827;text-align:right;white-space:nowrap;">${totals.map(esc).join("<br>")}</td></tr>
     </table>
     <p style="margin:0;font-size:13px;line-height:1.6;color:#6b7280;">Each invoice is attached as its own PDF (${payments.length} file${payments.length === 1 ? "" : "s"}).</p>`,
  );

  const text = [
    note,
    "",
    `${count} · ${label}`,
    ...payments.map(
      (p) => `${p.orderId} · ${formatDateTime(p.paidAt ?? p.createdAt)} · ${p.customerName} · ${formatMoney(String(p.amount), p.currency)}`,
    ),
    `Total: ${totals.join(" | ")}`,
    "",
    `Each invoice is attached as its own PDF (${payments.length} file${payments.length === 1 ? "" : "s"}).`,
  ].join("\n");

  return { subject: `IB Gram ${copy} invoices · ${label} (${payments.length})`, html, text, attachments };
}

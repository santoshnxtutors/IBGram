/**
 * The words of a student's "ask a parent to pay" link: the email we send the
 * parent for the student, the same message for WhatsApp or any other app, and
 * the note the student gets once it is paid.
 *
 * Pure (no sending). Each email is the built-in body of an editable IB Gram
 * email template (src/lib/notifications/templates.ts), so every input is a
 * plain string.
 */

export const PAY_LINK_DAYS = 7;

/** What a parent can pay with, said the same way everywhere. */
/** Priced in the payer's own currency where we can charge in it, else US dollars (as tutor payments do). */
export const PAY_METHODS = "any Visa, Mastercard or Amex card from any country, in your own currency; in India also UPI, netbanking and wallets";

type Mail = { subject: string; text: string; html: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function layout(heading: string, paragraphs: string[], button?: { label: string; href: string }, footer?: string): string {
  const p = paragraphs.map((x) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1f2a44">${x}</p>`).join("");
  const b = button
    ? `<p style="margin:22px 0"><a href="${esc(button.href)}" style="display:inline-block;background:#0f2350;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${esc(button.label)}</a></p>`
    : "";
  const f = footer ? `<p style="margin:18px 0 0;font-size:12.5px;color:#5b6b86">${footer}</p>` : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px"><h1 style="font-size:21px;margin:0 0 16px;color:#0b1530">${esc(heading)}</h1>${p}${b}${f}</div>`;
}

export type PayRequestInput = {
  /** The student's first name. */
  student: string;
  /** Who it is to, if the student gave a name ("Mum", "Mr Shah"). */
  parent: string | null;
  course: string;
  /** "1 year": how long access lasts once paid. */
  access: string;
  /** The student's own words, if any. */
  message: string | null;
  until: string;
  link: string;
};

export function payRequestMail(i: PayRequestInput): Mail {
  const subject = `${i.student} is asking you to pay for ${i.course}`;
  const quote = i.message ? `"${i.message}"` : null;
  const text = [
    `Hello${i.parent ? ` ${i.parent}` : ""},`,
    ``,
    `${i.student} would like ${i.course} on IB Gram for their revision, with ${i.access} of access.`,
    ...(quote ? [``, `${i.student} wrote: ${quote}`] : []),
    ``,
    `Pay here (link works until ${i.until}): ${i.link}`,
    ``,
    `You do not need an account. Pay with ${PAY_METHODS}. It opens on ${i.student}'s own account the moment you pay, and the receipt comes to you.`,
    `If you did not expect this, you can ignore it: nothing is charged unless you pay.`,
  ].join("\n");
  const html = layout(
    `${i.student} is asking you to pay`,
    [
      `${i.parent ? `Hello ${esc(i.parent)},<br>` : ""}${esc(i.student)} would like <b>${esc(i.course)}</b> on IB Gram for their revision, with ${esc(i.access)} of access.`,
      ...(quote ? [`<i>${esc(i.student)} wrote: ${esc(quote)}</i>`] : []),
      `You do not need an account. Pay with ${esc(PAY_METHODS)}. It opens on ${esc(i.student)}&rsquo;s own account the moment you pay, and the receipt comes to you.`,
    ],
    { label: "See the price and pay", href: i.link },
    `The link works until ${esc(i.until)}. If you did not expect this, ignore it: nothing is charged unless you pay. Secure payment by Razorpay.`,
  );
  return { subject, text, html };
}

/** The same request as one message, for WhatsApp, SMS, iMessage, WeChat or any app the family uses. */
export function payRequestMessage(i: PayRequestInput): string {
  return [
    `Hi${i.parent ? ` ${i.parent}` : ""}, could you pay for ${i.course} on IB Gram for my revision? It is ${i.access} of access.`,
    ...(i.message ? [i.message] : []),
    `Pay here, no account needed (cards from any country, or UPI in India): ${i.link}`,
    `The link works until ${i.until}.`,
  ].join("\n");
}

export type PaidInput = { student: string; payer: string | null; course: string; link: string };

/** To the student: it has been paid for, and it is open. */
export function payPaidMail(i: PaidInput): Mail {
  const who = i.payer ?? "Your parent";
  const subject = `${who} paid for ${i.course}: it is open`;
  const text = [
    `Hello ${i.student},`,
    ``,
    `${who} has paid for ${i.course}. It is open on your account now.`,
    ``,
    `Start here: ${i.link}`,
  ].join("\n");
  const html = layout(
    `${i.course} is open`,
    [`Hello ${esc(i.student)},`, `${esc(who)} has paid for <b>${esc(i.course)}</b>. It is open on your account now.`],
    { label: "Start now", href: i.link },
  );
  return { subject, text, html };
}

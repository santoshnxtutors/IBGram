/**
 * The emails and messages a team licence sends, in one place: the learner's
 * invitation (and the same words for WhatsApp), the owner's renewal reminder,
 * and the notice when a licence has ended: numbered steps, how long the link
 * works, and "please do not share".
 *
 * Pure (no sending). Each is the built-in body of an editable IB Gram email
 * template (src/lib/notifications/templates.ts), so staff can reword them in
 * the email centre; every input is therefore a plain string.
 */

export const INVITE_DAYS = 14;
export const RENEW_WARN_DAYS = 14;

type Mail = { subject: string; text: string; html: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** "5 January 2027": how every date in these emails reads. */
export const longDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function layout(heading: string, paragraphs: string[], button?: { label: string; href: string }, footer?: string): string {
  const p = paragraphs.map((x) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1f2a44">${x}</p>`).join("");
  const b = button
    ? `<p style="margin:22px 0"><a href="${esc(button.href)}" style="display:inline-block;background:#0f2350;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${esc(button.label)}</a></p>`
    : "";
  const f = footer ? `<p style="margin:18px 0 0;font-size:12.5px;color:#5b6b86">${footer}</p>` : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px"><h1 style="font-size:21px;margin:0 0 16px;color:#0b1530">${esc(heading)}</h1>${p}${b}${f}</div>`;
}

export type InviteInput = { teacher: string | null; licence: string; course: string; email: string; link: string; until: string };

export function inviteMail(i: InviteInput): Mail {
  const who = i.teacher ?? "Your teacher";
  const subject = `${who} has given you a login for ${i.course}`;
  const text = [
    `Hello,`,
    ``,
    `${who} has given you your own login for ${i.course} on IB Gram (${i.licence}).`,
    ``,
    `1. Open your private link (works until ${i.until}): ${i.link}`,
    `2. Sign in, or create a free account, with this email: ${i.email}`,
    `3. Press Join. The course opens with your own progress and mocks.`,
    ``,
    `Please do not share this link. It works only for ${i.email}, and every page shows your name.`,
  ].join("\n");
  const html = layout(
    `Your login for ${i.course}`,
    [
      `${esc(who)} has given you your own login for <b>${esc(i.course)}</b> on IB Gram (${esc(i.licence)}).`,
      `<b>1.</b> Open your private link below (works until ${i.until}).<br><b>2.</b> Sign in, or create a free account, with <b>${esc(i.email)}</b>.<br><b>3.</b> Press Join. The course opens with your own progress and mocks.`,
    ],
    { label: "Open my login", href: i.link },
    `Please do not share this link. It works only for ${esc(i.email)}, and every page shows your name.`,
  );
  return { subject, text, html };
}

/** The same invitation as one WhatsApp message, for the teacher to send from their phone. */
export function inviteWhatsApp(i: InviteInput): string {
  return [
    `Hello, ${i.teacher ? `${i.teacher} has` : "I have"} given you your own login for ${i.course} on IB Gram.`,
    `1. Open this link (works until ${i.until}): ${i.link}`,
    `2. Sign in or sign up with this email: ${i.email}`,
    `3. Press Join.`,
    `Please do not share this link.`,
  ].join("\n");
}

export type RenewInput = { owner: string | null; licence: string; plan: string; until: string; learners: number; link: string };

export function renewalWarningMail(r: RenewInput): Mail {
  const subject = `Your ${r.licence} licence ends on ${r.until}`;
  const lose = r.learners > 0 ? `${r.learners} learner${r.learners === 1 ? "" : "s"} will lose access on that day.` : "";
  const text = [
    `Hello${r.owner ? ` ${r.owner}` : ""},`,
    ``,
    `Your ${r.plan} licence for ${r.licence} ends on ${r.until}. ${lose}`,
    `Renew now and the new year starts from ${r.until}, so you lose no days. Every learner keeps their login and progress, and you can add or remove logins as you renew.`,
    ``,
    `Renew: ${r.link}`,
  ].join("\n");
  const html = layout(
    `Your licence ends on ${r.until}`,
    [
      `Your ${esc(r.plan)} licence for <b>${esc(r.licence)}</b> ends on <b>${r.until}</b>. ${esc(lose)}`,
      `Renew now and the new year starts from ${r.until}, so you lose no days. Every learner keeps their login and progress, and you can add or remove logins as you renew.`,
    ],
    { label: "Renew the licence", href: r.link },
  );
  return { subject, text, html };
}

export function endedMail(r: RenewInput): Mail {
  const subject = `Your ${r.licence} licence has ended`;
  const text = [
    `Hello${r.owner ? ` ${r.owner}` : ""},`,
    ``,
    `Your ${r.plan} licence for ${r.licence} ended on ${r.until}, and your learners can no longer open the course.`,
    `Renew and everyone's access comes back at once, with all their progress kept.`,
    ``,
    `Renew: ${r.link}`,
  ].join("\n");
  const html = layout(
    "Your licence has ended",
    [
      `Your ${esc(r.plan)} licence for <b>${esc(r.licence)}</b> ended on ${r.until}, and your learners can no longer open the course.`,
      `Renew and everyone's access comes back at once, with all their progress kept.`,
    ],
    { label: "Renew the licence", href: r.link },
  );
  return { subject, text, html };
}

export function orgCodeMail(o: { org: string; code: string }): Mail {
  const text = `Your IB Gram code to confirm ${o.org} is ${o.code}. It works for 15 minutes. If you did not ask for it, ignore this email.`;
  return {
    subject: `${o.code} is your IB Gram school code`,
    text,
    html: layout("Confirm your school's email", [
      `Your IB Gram code to confirm <b>${esc(o.org)}</b> is`,
      `<span style="font-size:30px;font-weight:800;letter-spacing:6px">${esc(o.code)}</span>`,
      "It works for 15 minutes. If you did not ask for it, ignore this email.",
    ]),
  };
}

export function orgApprovedMail(o: { org: string; link: string }): Mail {
  return {
    subject: `${o.org} is approved on IB Gram`,
    text: `${o.org} is approved for IB Gram's School plan. Choose a resource and buy logins for your learners: ${o.link}`,
    html: layout(`${o.org} is approved`, [`<b>${esc(o.org)}</b> is approved for IB Gram's School plan. Choose a resource and buy logins for your learners.`], { label: "Choose a resource", href: o.link }),
  };
}

export function orgRejectedMail(o: { org: string; note: string; link: string }): Mail {
  return {
    subject: "Your IB Gram school application",
    text: `We could not approve ${o.org} for the School plan yet. Reason: ${o.note}\n\nYou can correct the details and send it again: ${o.link}`,
    html: layout("Your school application", [`We could not approve <b>${esc(o.org)}</b> for the School plan yet.`, `<b>Reason:</b> ${esc(o.note)}`, "You can correct the details or attach a clearer document and send it again."], {
      label: "Open the application",
      href: o.link,
    }),
  };
}

/**
 * A renewal's new end: a period from the current end if it has not passed,
 * else from today, the same rule IB Gram's single resources use when a buyer
 * pays again (fulfilOrder extends from the access they still hold).
 */
export function renewedUntil(current: Date, accessDays: number, now: Date = new Date()): Date {
  const from = current > now ? current : now;
  return new Date(from.getTime() + accessDays * 86_400_000);
}

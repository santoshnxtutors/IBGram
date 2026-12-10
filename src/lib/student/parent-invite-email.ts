/**
 * The email that carries a parent's family link (studentplan.md §S6).
 *
 * ## Why it is here and not beside the action that sends it
 *
 * Because email HTML has to carry literal hex. Gmail strips `<style>` and
 * resolves no CSS variables, so every other body in `src/lib/emails.ts` inlines
 * its colours too — and `surface-rules.test.ts` rightly fails any file under
 * `src/app/(dashboard)/student` that hardcodes one, since in a dashboard file a
 * hex is almost always a mistake. Keeping the body out of the route tree keeps
 * that guard honest instead of carving an exception into it.
 *
 * ## What it is allowed to say
 *
 * This message goes to the address the student chose, so it may name them —
 * unlike the page the link lands on, which names nobody until the holder has
 * signed in with the address it was sent to. The two are deliberately not
 * symmetrical: an email has one recipient, and a link gets forwarded.
 *
 * Pure: no transport, no clock, no database. `sendGuardedEmail` does the
 * sending, counting and recording, and this returns the three strings it takes.
 */

import { esc } from "@/lib/emails";
import { emailLayout } from "@/lib/mail";

/** Matches `emails.ts` — the same paragraph colour and size, so a family that
 *  gets a receipt and an invite does not get two different-looking emails. */
const p = (html: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${html}</p>`;

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0;"><tr><td style="background:#0f766e;border-radius:8px;">
   <a href="${href}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${label}</a>
   </td></tr></table>`;

export type ParentInviteEmailInput = {
  /** The full accept URL, token and all. */
  link: string;
  /** The student's name, or `""` when the account has none. Never substituted
   *  with their email — that would put one family member's login address in
   *  another's inbox. */
  studentName: string;
  /** Whether the invite grants the optional chat scope. The email says what
   *  will be visible, so it has to know. */
  sharesChat: boolean;
};

export function parentInviteEmail(input: ParentInviteEmailInput) {
  const who = input.studentName.trim() || "A student";
  const subject = `${who} has given you access to their IB Gram account`;

  /**
   * The promoted scopes, then the optional one only if it was granted.
   *
   * Listing chat unconditionally and hoping the parent reads a caveat is how a
   * student finds out their messages were shared after the fact. If it is not
   * granted, the email says so in a sentence of its own.
   */
  const seen = [
    "their timetable and classes",
    "whether they turned up",
    "invoices, packages and payments",
    ...(input.sharesChat ? ["their messages with tutors"] : []),
  ];

  const text = [
    `${who} has added you as a parent on IB Gram.`,
    "",
    "Open this link to accept:",
    input.link,
    "",
    `You will be able to see: ${seen.join(", ")}.`,
    ...(input.sharesChat ? [] : ["You will NOT see their messages with tutors unless they turn that on."]),
    "",
    "The link works once and expires in 7 days. If you were not expecting it, ignore this email.",
  ].join("\n");

  /**
   * The HTML gets the name ESCAPED; the subject and the text part keep it raw.
   *
   * `who` is the student's own name, which accepts any characters, and this
   * goes to whatever address they type. Unescaped, a name like
   * `<a href="...">Accept</a>` became a live look-alike link in an email sent
   * from IB Gram's own domain.
   */
  const whoHtml = esc(who);
  const html = emailLayout(
    `${whoHtml} has given you access to their IB Gram account`,
    p(`${whoHtml} has added you as a parent on their IB Gram account.`) +
      button(input.link, "Accept and see their account") +
      p(`You will be able to see: ${seen.join(", ")}.`) +
      (input.sharesChat
        ? ""
        : p("You will <strong>not</strong> see their messages with tutors unless they turn that on.")) +
      p("The link works once and expires in 7 days. If you were not expecting this email, you can ignore it."),
  );

  return { subject, html, text };
}

/**
 * The guardian confirmation the demo booking sheet sends (an under-18 student
 * named this address as their parent or guardian). The link lands on a page
 * that shows the statement and asks for one press; nothing is recorded as the
 * guardian's agreement until then.
 *
 * "Asked for", not "booked": the same email goes when the demo is booked and
 * when it becomes a request the tutor may still decline.
 */
export function guardianConsentEmail(input: { link: string; studentName: string; statement: string }) {
  const who = input.studentName.trim() || "A student";
  const subject = `Please confirm: ${who} asked for a free IB Gram demo`;
  const text = [
    `${who} asked for a free demo class on IB Gram and named you as their parent or guardian.`,
    "",
    "Because they are under 18, we ask you to confirm this agreement:",
    input.statement,
    "",
    "Confirm here (the link works once and expires in 7 days):",
    input.link,
    "",
    "If you do not know this student, ignore this email and nothing is recorded in your name.",
  ].join("\n");
  const whoHtml = esc(who);
  const html = emailLayout(
    `Please confirm for ${whoHtml}`,
    p(`${whoHtml} asked for a free demo class on IB Gram and named you as their parent or guardian.`) +
      p(`Because they are under 18, we ask you to confirm this agreement: <em>${esc(input.statement)}</em>`) +
      button(input.link, "Review and confirm") +
      p("The link works once and expires in 7 days. If you do not know this student, ignore this email and nothing is recorded in your name."),
  );
  return { subject, html, text };
}

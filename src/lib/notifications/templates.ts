/**
 * Email bodies as editable rows, with the code as the floor.
 *
 * `src/lib/emails.ts` keeps the eight hand-written bodies. This module puts an
 * `EmailTemplate` row in front of them when one exists and is enabled, and
 * falls back to the function whenever the row is missing, disabled, or cannot
 * be rendered.
 *
 * The fallback is the point. A template editor that lets somebody break a
 * payment receipt by saving a typo is worse than no template editor: the
 * failure arrives weeks later as "I never got my invoice", with nothing in the
 * logs that looks like a bug. So a row is an override, never a dependency.
 *
 * Two smaller rules follow from the same thinking:
 *
 *   - an unknown `{{variable}}` renders as empty string. Shipping the literal
 *     `{{name}}` to a customer is worse than shipping a slightly bare
 *     sentence, and it is the most common template mistake there is;
 *   - a row with no text part gets one derived from its HTML, because an
 *     HTML-only email reads as spam to every filter that scores it.
 */

import { prisma } from "@/lib/db";
import { endedMail, inviteMail, orgApprovedMail, orgCodeMail, orgRejectedMail, renewalWarningMail } from "@/lib/resources/licence-mail";
import { payPaidMail, payRequestMail } from "@/lib/resources/pay-link-mail";
import {
  automationEmail,
  chatUnlockedEmail,
  classReminderEmail,
  demoBookedEmail,
  demoScheduledEmail,
  esc,
  newMessageEmail,
  parentCredentialsEmail,
  paymentReceiptEmail,
  reviewRequestEmail,
  studentCredentialsEmail,
  tutorCredentialsEmail,
  tutorProfileReminderEmail,
} from "@/lib/emails";
import { emailLayout } from "@/lib/mail";
import { studentDigestEmail } from "@/lib/student/digest";
import { tutorDigestEmail } from "@/lib/tutor/digest";

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

export type TemplateBody = { subject: string; html: string; text: string };

/** Flat on purpose: `{{name}}`, not `{{user.profile.name}}`. */
export type TemplateVariables = Record<string, string>;

/** The shape `EmailTemplate.variables` holds — drives the admin picker. */
export type TemplateVariableSpec = { name: string; label: string; example: string };

/**
 * A row, reduced to the three columns rendering needs.
 *
 * Structural rather than the Prisma type, so a test can hand this a literal
 * and so a caller that already loaded the row can pass it in.
 */
export type TemplateRow = { subject: string; bodyHtml: string; bodyText: string };

export type RenderedTemplate = TemplateBody & { source: "row" | "built-in" };

export type BuiltInTemplate = {
  key: string;
  label: string;
  /** The exported function in `src/lib/emails.ts` this key falls back to. */
  fn: string;
  variables: readonly TemplateVariableSpec[];
  render: (variables: TemplateVariables) => TemplateBody;
};

/* -------------------------------------------------------------------------- */
/* Substitution                                                               */
/* -------------------------------------------------------------------------- */

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** `{{name}}` from `variables`. Unknown names render as empty string. */
export function fill(template: string, variables: TemplateVariables): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => variables[name] ?? "");
}

/** A readable text part for a row that only has HTML. */
function textFromHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/tr>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderRow(row: TemplateRow, variables: TemplateVariables): TemplateBody {
  const subject = fill(row.subject, variables);
  const text = fill(row.bodyText, variables);

  /**
   * Variables go into the HTML ESCAPED.
   *
   * Event payloads carry text people typed — a broadcast's subject and body, a
   * chat preview, a name — and an admin's template is free to drop any of them
   * into its HTML. Filled raw, `{{body}}` became live markup (a look-alike
   * button, a phishing link) in an email from IB Gram's own domain, which the
   * built-in emails already refuse. A variable whose name ends in `Html`
   * (`summaryHtml` from the digest) is markup this server built and escaped
   * itself, so it passes through as-is.
   */
  const htmlSafe = Object.fromEntries(
    Object.entries(variables).map(([name, value]) => [name, name.endsWith("Html") ? value : esc(value ?? "")]),
  ) as TemplateVariables;
  const body = fill(row.bodyHtml, htmlSafe);

  // An admin who typed a paragraph gets the brand shell; one who pasted a
  // whole document gets it verbatim.
  const html = /<html[\s>]/i.test(body) ? body : emailLayout(fill(row.subject, htmlSafe), body);

  // The plain-text fallback is derived from the RAW fill, or it would show "&lt;".
  return { subject, html, text: text.trim() ? text : textFromHtml(fill(row.bodyHtml, variables)) };
}

/* -------------------------------------------------------------------------- */
/* The built-ins                                                              */
/* -------------------------------------------------------------------------- */

const str = (variables: TemplateVariables, name: string, fallback = ""): string =>
  (variables[name] ?? "").trim() || fallback;

const role = (variables: TemplateVariables): "student" | "tutor" =>
  str(variables, "viewerRole") === "tutor" ? "tutor" : "student";

/**
 * A date from a string variable.
 *
 * An unparseable value stays unparseable and renders as "Invalid Date".
 * Substituting "now" would be worse: a demo confirmation that states the wrong
 * time reads as correct, and the family turns up on the wrong day. Visibly
 * broken gets reported; plausibly wrong does not.
 */
const date = (variables: TemplateVariables, ...names: string[]): Date => {
  for (const name of names) if (variables[name]) return new Date(variables[name]!);
  return new Date("");
};

const v = (name: string, label: string, example: string): TemplateVariableSpec => ({ name, label, example });

const NAME = v("name", "Recipient's name", "Aarav Shah");

const RESOURCES_INVITE_VARIABLES = [
  v("teacher", "Teacher or buyer", "Ms Priya Rao"),
  v("licence", "Licence", "Tutor licence"),
  v("course", "Course", "MYP 5 Extended Mathematics"),
  v("email", "Learner's email", "aarav@example.com"),
  v("until", "Link works until", "5 January 2027"),
  v("ctaHref", "Private join link", "https://www.ibgram.com/join/abc123/"),
];

const RESOURCES_RENEW_VARIABLES = [
  v("name", "Owner's first name", "Priya"),
  v("licence", "Course", "MYP 5 Extended Mathematics"),
  v("plan", "Plan", "Tutor"),
  v("until", "End date", "17 December 2027"),
  v("learners", "Learners seated", "12"),
  v("ctaHref", "Licence page", "https://www.ibgram.com/licences/abc/"),
];

const renewInput = (variables: TemplateVariables) => ({
  owner: str(variables, "name") || null,
  licence: str(variables, "licence"),
  plan: str(variables, "plan", "Team"),
  until: str(variables, "until"),
  learners: Number(str(variables, "learners", "0")) || 0,
  link: str(variables, "ctaHref", "https://www.ibgram.com/licences/"),
});

/** What a weekly digest is rendered from. One set, because both composers take the same shape. */
const DIGEST_VARIABLES = [
  NAME,
  v("weekOf", "Week starting (Monday)", "30 November 2026"),
  v("summary", "The week, one line each — for the text body", "3 classes last week: 2 completed, 1 cancelled."),
  v("summaryHtml", "The week, as HTML — for the HTML body", "3 classes last week: 2 completed, 1 cancelled."),
  v("ctaHref", "Dashboard link", "https://www.ibgram.com/student"),
];

export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    key: "tutor.credentials",
    label: "Tutor login details",
    fn: "tutorCredentialsEmail",
    variables: [NAME, v("email", "Login email", "tutor@example.com"), v("password", "Password", "Xk28fqRa")],
    render: (variables) =>
      tutorCredentialsEmail({
        name: str(variables, "name", "there"),
        email: str(variables, "email"),
        password: str(variables, "password"),
      }),
  },
  {
    key: "student.credentials",
    label: "Student login details",
    fn: "studentCredentialsEmail",
    variables: [NAME, v("email", "Login email", "student@example.com"), v("password", "Password", "Xk28fqRa")],
    render: (variables) =>
      studentCredentialsEmail({
        name: str(variables, "name", "there"),
        email: str(variables, "email"),
        password: str(variables, "password"),
      }),
  },
  {
    key: "demo.scheduled",
    label: "Demo class scheduled",
    fn: "demoScheduledEmail",
    variables: [
      v("recipientName", "Recipient's name", "Aarav Shah"),
      v("otherPartyName", "The other party", "Dr Meera Rao"),
      v("viewerRole", "Who is reading it", "student"),
      v("subject", "Subject", "IB DP Physics HL"),
      v("scheduledAt", "When (ISO)", "2026-03-04T15:30:00.000Z"),
      v("meetLink", "Google Meet link", "https://meet.google.com/abc-defg-hij"),
    ],
    render: (variables) =>
      demoScheduledEmail({
        recipientName: str(variables, "recipientName", "there"),
        otherPartyName: str(variables, "otherPartyName", "your tutor"),
        viewerRole: role(variables),
        subject: str(variables, "subject", "your subject"),
        // `scheduledAt` is the declared name on both sides; `when` is accepted
        // as well for a row written before that was settled. Either way the
        // value has to be a date the runtime can parse — prose stays "Invalid
        // Date", visibly, rather than being guessed at.
        scheduledAt: date(variables, "scheduledAt", "when"),
        meetLink: str(variables, "meetLink") || null,
      }),
  },
  {
    key: "message.new",
    label: "New chat message",
    fn: "newMessageEmail",
    variables: [
      v("recipientName", "Recipient's name", "Aarav Shah"),
      v("senderName", "Sender's name", "Dr Meera Rao"),
      v("senderRole", "Sender's role", "tutor"),
      v("preview", "Message preview", "Could we move Thursday to 5pm?"),
      v("threadUrl", "Link to the thread", "https://www.ibgram.com/student/messages/"),
    ],
    render: (variables) =>
      newMessageEmail({
        recipientName: str(variables, "recipientName", "there"),
        senderName: str(variables, "senderName", "your tutor"),
        senderRole: str(variables, "senderRole") === "student" ? "student" : "tutor",
        preview: str(variables, "preview"),
        threadUrl: str(variables, "threadUrl", "https://www.ibgram.com/login"),
      }),
  },
  {
    key: "chat.unlocked",
    label: "Chat unlocked after payment",
    fn: "chatUnlockedEmail",
    variables: [
      v("recipientName", "Recipient's name", "Aarav Shah"),
      v("otherPartyName", "The other party", "Dr Meera Rao"),
      v("viewerRole", "Who is reading it", "student"),
      v("amount", "Amount paid", "₹12,000"),
    ],
    render: (variables) =>
      chatUnlockedEmail({
        recipientName: str(variables, "recipientName", "there"),
        otherPartyName: str(variables, "otherPartyName", "your tutor"),
        viewerRole: role(variables),
        amount: str(variables, "amount"),
      }),
  },
  {
    key: "tutor.profile-reminder",
    label: "Unfinished tutor profile",
    fn: "tutorProfileReminderEmail",
    variables: [NAME, v("reminderNumber", "Which reminder", "1"), v("signedUpOn", "Signed up on", "4 March 2026")],
    render: (variables) =>
      tutorProfileReminderEmail({
        name: str(variables, "name", "there"),
        reminderNumber: Number(str(variables, "reminderNumber", "1")) || 1,
        signedUpOn: str(variables, "signedUpOn") || undefined,
      }),
  },
  {
    /**
     * The second nudge, as its own key.
     *
     * It is the same body with `reminderNumber: 2`, so the tempting move is to
     * drop this entry and let the number be a variable. That would be wrong:
     * `tutor.profile-reminder.2` is already a key — `src/lib/automation/actions.ts`
     * registers it and a seeded starter rule ("Tutor profile reminder (7 days)")
     * names it in the live database. A rule asking for a key this list does not
     * have gets `null` from `renderTemplate`, which sends nothing at all.
     *
     * So the key has to exist here for the same reason the spelling had to be
     * settled: a template nobody can look up is a template nobody can edit, and
     * an editor that silently cannot reach one of the mails it claims to manage
     * is worse than one that never offered.
     *
     * `reminderNumber` stays a variable and simply defaults to 2 here, so the
     * two entries cannot drift into two different bodies.
     */
    key: "tutor.profile-reminder.2",
    label: "Unfinished tutor profile (second nudge)",
    fn: "tutorProfileReminderEmail",
    variables: [NAME, v("reminderNumber", "Which reminder", "2"), v("signedUpOn", "Signed up on", "4 March 2026")],
    render: (variables) =>
      tutorProfileReminderEmail({
        name: str(variables, "name", "there"),
        reminderNumber: Number(str(variables, "reminderNumber", "2")) || 2,
        signedUpOn: str(variables, "signedUpOn") || undefined,
      }),
  },
  {
    key: "payment.receipt",
    label: "Payment receipt",
    fn: "paymentReceiptEmail",
    variables: [
      v("customerName", "Customer's name", "Aarav Shah"),
      v("orderId", "Invoice number", "order_PqR12stU"),
      v("amount", "Amount paid", "₹12,000"),
      v("paidOn", "Payment date", "4 March 2026"),
      v("tutorName", "Tutor", "Dr Meera Rao"),
      v("description", "Paid for", "8 sessions of IB DP Physics HL"),
      v("method", "Payment method", "UPI"),
      v("transactionId", "Transaction id", "pay_PqR12stU"),
    ],
    render: (variables) =>
      paymentReceiptEmail({
        customerName: str(variables, "customerName", "there"),
        orderId: str(variables, "orderId"),
        amount: str(variables, "amount"),
        paidOn: str(variables, "paidOn"),
        tutorName: str(variables, "tutorName") || null,
        description: str(variables, "description") || null,
        method: str(variables, "method") || null,
        transactionId: str(variables, "transactionId") || null,
      }),
  },
  {
    /** An invoice staff raised and issued, sent to whoever pays it. */
    key: "invoice.issued",
    label: "Invoice issued",
    fn: "automationEmail",
    variables: [
      NAME,
      v("number", "Invoice number", "IBG-2026-0042"),
      v("amount", "Amount due", "₹12,000.00"),
      v("dueOn", "Due date", "15 December 2026"),
      v("ctaHref", "Link to pay or view", "https://www.ibgram.com/student/payments/invoices/inv_123/"),
    ],
    render: (variables) =>
      automationEmail({
        heading: `Invoice ${str(variables, "number")}`,
        greetingName: str(variables, "name") || null,
        paragraphs: [
          `IB Gram has issued invoice ${str(variables, "number")} for ${str(variables, "amount")}.`,
          str(variables, "dueOn") ? `It is due on ${str(variables, "dueOn")}.` : "",
          // Not "pay online": package, taxed and zero invoices have no Pay now.
          "Open it to see how to pay it, or use Save as PDF to keep a copy.",
          "Reply to this email if anything on it looks wrong.",
        ].filter(Boolean),
        cta: { href: str(variables, "ctaHref", "https://www.ibgram.com/student/payments/"), label: "Open the invoice" },
      }),
  },
  {
    /**
     * The catch-all, and the fallback for every event with no bespoke body.
     *
     * `automationEmail` already takes a heading, paragraphs and a button,
     * which is exactly the shape an `EmailTemplate` row holds — so an event
     * with no hand-written template still has something correct to send while
     * somebody writes the row.
     */
    key: "automation.generic",
    label: "Generic notice",
    fn: "automationEmail",
    variables: [
      v("heading", "Heading", "Your tuition package is running low"),
      NAME,
      v("body", "Body", "There are two sessions left on your current package."),
      v("ctaHref", "Button link", "https://www.ibgram.com/student/payments/"),
      v("ctaLabel", "Button label", "View my package"),
    ],
    render: (variables) => {
      const heading = str(variables, "heading", "An update from IB Gram");
      const body = str(variables, "body");
      const href = str(variables, "ctaHref");
      return automationEmail({
        heading,
        // `name` is the declared name; `greetingName` is accepted too, since
        // that is what `automationEmail` itself calls the field.
        greetingName: str(variables, "name") || str(variables, "greetingName") || null,
        paragraphs: body ? [body] : [],
        ...(href ? { cta: { href, label: str(variables, "ctaLabel", "Open IB Gram") } } : {}),
      });
    },
  },
  {
    /** Class and demo reminders, from the sweeps. */
    key: "class.reminder",
    label: "Class and demo reminder",
    fn: "classReminderEmail",
    variables: [
      NAME,
      v("heading", "Heading", "Your class starts within the hour"),
      v("subject", "Subject", "IB DP Physics HL"),
      v("when", "Start time, in the reader's zone", "Wed, 2 Dec 2026, 4:30 PM (Asia/Kolkata)"),
      v("joinUrl", "Classroom link", "https://www.ibgram.com/studio/abc123/"),
    ],
    render: (variables) =>
      classReminderEmail({
        name: str(variables, "name", "there"),
        heading: str(variables, "heading", "Your class is coming up"),
        subject: str(variables, "subject", "your class"),
        when: str(variables, "when"),
        joinUrl: str(variables, "joinUrl") || null,
      }),
  },
  {
    key: "demo.booked",
    label: "Free demo booked (classroom)",
    fn: "demoBookedEmail",
    variables: [
      NAME,
      v("heading", "Heading", "Your demo class is booked"),
      v("lead", "Opening sentence", "Your free demo with Dr Meera Rao is booked."),
      v("subject", "Subject", "IB DP Physics HL"),
      v("when", "Start time", "Wed, 2 Dec 2026, 4:30 PM (Asia/Kolkata)"),
      v("minutes", "Length in minutes", "60"),
      v("url", "Classroom link", "https://www.ibgram.com/studio/abc123/"),
      v("loginEmail", "New account's login email", "student@example.com"),
      v("password", "New account's password", "Xk28fqRa"),
      v("loginDetails", "Login block, new accounts only (text body)", "Login: student@example.com"),
      v("loginDetailsHtml", "Login block, new accounts only (HTML body)", "<p>Login: student@example.com</p>"),
    ],
    render: (variables) =>
      demoBookedEmail({
        name: str(variables, "name", "there"),
        heading: str(variables, "heading", "Your demo class is booked"),
        lead: str(variables, "lead"),
        subject: str(variables, "subject", "your subject"),
        when: str(variables, "when"),
        minutes: str(variables, "minutes", "60"),
        url: str(variables, "url"),
        credentials: variables.password
          ? { email: str(variables, "loginEmail"), password: variables.password }
          : null,
      }),
  },
  {
    key: "review.requested",
    label: "Review request",
    fn: "reviewRequestEmail",
    variables: [
      NAME,
      v("tutorName", "Tutor", "Dr Meera Rao"),
      v("subject", "Class subject", "IB DP Physics HL"),
      v("days", "Days the link still works", "30"),
      v("ctaHref", "Review form link", "https://www.ibgram.com/review/meera-rao/"),
    ],
    render: (variables) =>
      reviewRequestEmail({
        name: str(variables, "name"),
        tutorName: str(variables, "tutorName", "your tutor"),
        subject: str(variables, "subject"),
        days: str(variables, "days", "30"),
        ctaHref: str(variables, "ctaHref", "https://www.ibgram.com/login"),
      }),
  },
  {
    key: "parent.credentials",
    label: "Parent login details",
    fn: "parentCredentialsEmail",
    variables: [
      NAME,
      v("familyName", "Family", "The Shah family"),
      v("email", "Login email", "parent@example.com"),
      v("password", "Password", "Xk28fqRa"),
    ],
    render: (variables) =>
      parentCredentialsEmail({
        name: str(variables, "name", "there"),
        familyName: str(variables, "familyName", "your family"),
        email: str(variables, "email"),
        password: str(variables, "password"),
      }),
  },
  /**
   * The weekly digests. Built in for the same reason every other key here is:
   * the admin catalogue lists them, and a key the catalogue offers but the
   * sender cannot render is a broken row in the email centre with no preview
   * and no fallback when its database row is bad.
   */
  { key: "student.digest", label: "Weekly digest (students)", fn: "automationEmail", variables: DIGEST_VARIABLES, render: studentDigestEmail },
  { key: "tutor.digest", label: "Weekly digest (tutors)", fn: "automationEmail", variables: DIGEST_VARIABLES, render: tutorDigestEmail },
  /*
   * Resources team licences: the bodies live in src/lib/resources/licence-mail.ts,
   * next to the code that sends them.
   */
  {
    key: "resources.seat.invite",
    label: "Team licence: learner invitation",
    fn: "inviteMail",
    variables: RESOURCES_INVITE_VARIABLES,
    render: (variables) =>
      inviteMail({
        teacher: str(variables, "teacher") || null,
        licence: str(variables, "licence", "Team licence"),
        course: str(variables, "course"),
        email: str(variables, "email"),
        link: str(variables, "ctaHref", "https://www.ibgram.com/login"),
        until: str(variables, "until"),
      }),
  },
  {
    key: "resources.licence.renewal",
    label: "Team licence: renewal reminder",
    fn: "renewalWarningMail",
    variables: RESOURCES_RENEW_VARIABLES,
    render: (variables) => renewalWarningMail(renewInput(variables)),
  },
  {
    key: "resources.licence.ended",
    label: "Team licence: ended",
    fn: "endedMail",
    variables: RESOURCES_RENEW_VARIABLES,
    render: (variables) => endedMail(renewInput(variables)),
  },
  {
    key: "resources.org.code",
    label: "School check: email code",
    fn: "orgCodeMail",
    variables: [v("org", "Organisation", "Green Valley International School"), v("code", "6-digit code", "482913")],
    render: (variables) => orgCodeMail({ org: str(variables, "org"), code: str(variables, "code") }),
  },
  {
    key: "resources.org.approved",
    label: "School check: approved",
    fn: "orgApprovedMail",
    variables: [v("org", "Organisation", "Green Valley International School"), v("ctaHref", "Resources link", "https://www.ibgram.com/resources/")],
    render: (variables) => orgApprovedMail({ org: str(variables, "org"), link: str(variables, "ctaHref", "https://www.ibgram.com/resources/") }),
  },
  {
    key: "resources.org.rejected",
    label: "School check: not approved",
    fn: "orgRejectedMail",
    variables: [
      v("org", "Organisation", "Green Valley International School"),
      v("note", "Reason the applicant reads", "The document does not name the school."),
      v("ctaHref", "Application link", "https://www.ibgram.com/licences/apply/"),
    ],
    render: (variables) =>
      orgRejectedMail({ org: str(variables, "org"), note: str(variables, "note"), link: str(variables, "ctaHref", "https://www.ibgram.com/licences/apply/") }),
  },
  /** Resources pay links: the bodies live in src/lib/resources/pay-link-mail.ts. */
  {
    key: "resources.pay.request",
    label: "Pay link: request to a parent",
    fn: "payRequestMail",
    variables: [
  v("student", "Student's first name", "Aarav"),
  v("parent", "Parent's name (if given)", "Mum"),
  v("course", "Course", "MYP 5 Extended Mathematics"),
  v("access", "Access length", "1 year"),
  v("message", "Student's note", "This is the one my teacher recommended."),
  v("until", "Link works until", "24 December 2026"),
  v("ctaHref", "Pay link", "https://www.ibgram.com/pay/abc123/"),
    ],
    render: (variables) =>
      payRequestMail({
        student: str(variables, "student", "Your child"),
        parent: str(variables, "parent") || null,
        course: str(variables, "course"),
        access: str(variables, "access", "1 year"),
        message: str(variables, "message") || null,
        until: str(variables, "until"),
        link: str(variables, "ctaHref", "https://www.ibgram.com/resources/"),
      }),
  },
  {
    key: "resources.pay.paid",
    label: "Pay link: paid, to the student",
    fn: "payPaidMail",
    variables: [
      v("name", "Student's first name", "Aarav"),
      v("payer", "Who paid (if they gave a name)", "Neha Shah"),
      v("course", "Course", "MYP 5 Extended Mathematics"),
      v("ctaHref", "Course link", "https://www.ibgram.com/student/resources/myp-5-extended-maths/"),
    ],
    render: (variables) =>
      payPaidMail({
        student: str(variables, "name", "there"),
        payer: str(variables, "payer") || null,
        course: str(variables, "course"),
        link: str(variables, "ctaHref", "https://www.ibgram.com/student/resources/"),
      }),
  },
];

const BUILT_IN_BY_KEY = new Map(BUILT_IN_TEMPLATES.map((t) => [t.key, t]));

/**
 * There are no key aliases, deliberately.
 *
 * There was one: the admin catalogue spelled the profile reminder
 * `tutor.profile_reminder` while this module, `src/lib/automation/actions.ts`
 * and the seeded starter rules all spelled it `tutor.profile-reminder`, and an
 * alias bridged the two. Both lists now say `tutor.profile-reminder`, so the
 * bridge is gone — a lookup table of spellings is a place for the next
 * disagreement to hide instead of failing. `email-centre.test.ts` compares the
 * two key sets, so a new mismatch is a red test rather than a template that
 * looks edited and is never used.
 */

/** The key every built-in falls back to when an event has no bespoke body. */
export const GENERIC_TEMPLATE_KEY = "automation.generic";

export function builtInTemplate(key: string): BuiltInTemplate | null {
  return BUILT_IN_BY_KEY.get(key) ?? null;
}

/**
 * The template an event uses when its rule does not name one.
 *
 * Deliberately short. Anything audience-dependent — credentials go to a tutor
 * or to a student, and the wording differs — belongs on the rule, where
 * somebody chose it, not in a guess made from the event type.
 */
const TEMPLATE_BY_EVENT: Record<string, string> = {
  "demo.requested": "demo.scheduled",
  "demo.confirmed": "demo.scheduled",
  "demo.reminder_24h": "demo.scheduled",
  "demo.reminder_1h": "demo.scheduled",
  "message.first": "message.new",
  "payment.succeeded": "payment.receipt",
};

export function templateKeyForEvent(eventType: string): string {
  return TEMPLATE_BY_EVENT[eventType] ?? GENERIC_TEMPLATE_KEY;
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The enabled row for this key, or null.
 *
 * Never throws: an unreachable or unmigrated table means "no row", which
 * renders the built-in. A send must not fail because the override table is
 * missing.
 */
export async function loadTemplate(key: string): Promise<TemplateRow | null> {
  try {
    return await prisma.emailTemplate.findFirst({
      where: { key, enabled: true },
      select: { subject: true, bodyHtml: true, bodyText: true },
    });
  } catch (caught) {
    console.error(`[notifications] could not read the template "${key}":`, caught);
    return null;
  }
}

/**
 * Render one email body.
 *
 * Order: the enabled row, then the built-in function. A row that throws, or
 * renders an empty subject or an empty body, is treated as absent — a
 * half-rendered email is a broken email, and the built-in is known to work.
 *
 * Returns null only when there is no row AND no built-in for the key, which
 * means somebody disabled a row for a key the code has never heard of. The
 * caller then sends nothing, which is the only honest option: there is no
 * body to send.
 *
 * `row` lets a caller that already loaded the row (a fan-out to 200 people
 * loads it once) skip the lookup. Omit it and the lookup happens here.
 */
export async function renderTemplate(
  key: string,
  variables: TemplateVariables,
  row?: TemplateRow | null,
): Promise<RenderedTemplate | null> {
  const stored = row === undefined ? await loadTemplate(key) : row;

  if (stored) {
    try {
      const rendered = renderRow(stored, variables);
      if (rendered.subject.trim() && rendered.html.trim()) return { ...rendered, source: "row" };
      console.error(`[notifications] the template row "${key}" rendered empty; using the built-in`);
    } catch (caught) {
      console.error(`[notifications] the template row "${key}" failed to render; using the built-in:`, caught);
    }
  }

  const builtIn = BUILT_IN_BY_KEY.get(key);
  if (!builtIn) {
    console.error(`[notifications] no template row and no built-in for "${key}"; nothing sent`);
    return null;
  }

  try {
    return { ...builtIn.render(variables), source: "built-in" };
  } catch (caught) {
    console.error(`[notifications] the built-in template "${key}" failed to render:`, caught);
    return null;
  }
}

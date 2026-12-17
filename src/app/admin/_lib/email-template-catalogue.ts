/**
 * The built-in emails, and the substitution the editor previews with.
 *
 * Pure and import-free, so the client editor, the server page and the test all
 * share one list. No `server-only`, no Prisma, no import of
 * `@/lib/notifications/templates` — the client bundle must not pull a module
 * that reaches the mail transport.
 *
 * ## What the catalogue is for
 *
 * `EmailTemplate.variables` holds `[{ name, label, example }]` and drives both
 * the picker and the preview. A template with no row yet has no variables, so
 * something has to say what `tutor.credentials` supports before anybody can
 * draft it — otherwise the first draft of every template starts from a blank
 * picker and the operator guesses the placeholder names from the code.
 *
 * The examples are also the preview's values and the send-to-self test's
 * values, which is why none of them is a real person: they get rendered and
 * emailed.
 */

export type TemplateVariable = {
  name: string;
  label: string;
  example: string;
};

export type BuiltInTemplate = {
  /** Matches the function in `src/lib/emails.ts` and the key a rule names. */
  key: string;
  label: string;
  /** When this one is sent, in one line. */
  what: string;
  /** True for mail that must flow even when the kill switch is on. */
  transactional: boolean;
  variables: TemplateVariable[];
};

/**
 * One entry per function in `src/lib/emails.ts`.
 *
 * The keys and the variable NAMES mirror `BUILT_IN_TEMPLATES` in
 * `src/lib/notifications/templates.ts`, and `email-centre.test.ts` fails if
 * they drift. That guard is not theoretical: this list said
 * `tutor.profile_reminder` while the sender and three live automation rules
 * said `tutor.profile-reminder`, so a row saved under this spelling would have
 * been edited, enabled, previewed, tested — and never used, because nothing
 * looked it up under that name. A template editor that looks like it worked is
 * the worst failure this surface has.
 *
 * The names matter as much as the keys. `renderTemplate` fills an unknown
 * `{{placeholder}}` with an empty string, so a variable this list invents is a
 * picker button that silently deletes a sentence.
 *
 * This file cannot import the sender's list to derive from it: that module
 * reaches Prisma and nodemailer, and this one is in the client bundle for the
 * editor's picker. Hence a copy plus a test, rather than one list.
 */
const NAME: TemplateVariable = { name: "name", label: "Recipient's name", example: "Aarav Shah" };

/**
 * The two digests take the same five variables.
 *
 * `summary` and `summaryHtml` are the same lines twice because the sender
 * fills placeholders without escaping: the lines carry tutor-typed text (a
 * subject, a homework mark), so the HTML body needs the copy the sender has
 * already escaped, and the text body needs the one it has not.
 */
const digestVariables = (lines: string[], dashboard: string): TemplateVariable[] => [
  NAME,
  { name: "weekOf", label: "Week starting (Monday)", example: "30 November 2026" },
  { name: "summary", label: "The week, one line each — for the text body", example: lines.join("\n") },
  { name: "summaryHtml", label: "The week, as HTML — for the HTML body", example: lines.join("<br>") },
  { name: "ctaHref", label: "Dashboard link", example: dashboard },
];

const RENEW_VARIABLES: TemplateVariable[] = [
  { name: "name", label: "Owner's first name", example: "Priya" },
  { name: "licence", label: "Course", example: "MYP 5 Extended Mathematics" },
  { name: "plan", label: "Plan", example: "Tutor" },
  { name: "until", label: "End date", example: "17 December 2027" },
  { name: "learners", label: "Learners seated", example: "12" },
  { name: "ctaHref", label: "Licence page", example: "https://www.ibgram.com/licences/abc/" },
];

export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    key: "tutor.credentials",
    label: "Tutor login details",
    what: "An admin created a tutor account. Carries the password, so it has to arrive.",
    transactional: true,
    variables: [
      NAME,
      { name: "email", label: "Login email", example: "tutor@example.com" },
      { name: "password", label: "Password", example: "Xk28fqRa" },
    ],
  },
  {
    key: "student.credentials",
    label: "Student login details",
    what: "An admin created a student account. Carries the password.",
    transactional: true,
    variables: [
      NAME,
      { name: "email", label: "Login email", example: "student@example.com" },
      { name: "password", label: "Password", example: "Xk28fqRa" },
    ],
  },
  {
    key: "demo.scheduled",
    label: "Demo class scheduled",
    what: "Sent to both sides when a demo is booked. Carries the time and the Meet link.",
    transactional: true,
    variables: [
      { name: "recipientName", label: "Recipient's name", example: "Aarav Shah" },
      { name: "otherPartyName", label: "The other party", example: "Dr Meera Rao" },
      { name: "viewerRole", label: "Who is reading it (student or tutor)", example: "student" },
      { name: "subject", label: "Subject", example: "IB DP Physics HL" },
      /**
       * An ISO timestamp, not prose.
       *
       * `demoScheduledEmail` takes a real `Date` and formats it itself, so the
       * sender parses this value. Anything it cannot parse renders "Invalid
       * Date" rather than being guessed at — which is the right behaviour, and
       * the reason this example is a timestamp: a preview that shows a
       * confidently wrong time to a family is worse than one that is visibly
       * broken.
       */
      { name: "scheduledAt", label: "When (ISO timestamp)", example: "2026-03-04T15:30:00.000Z" },
      { name: "meetLink", label: "Google Meet link", example: "https://meet.google.com/abc-defg-hij" },
    ],
  },
  {
    key: "message.new",
    label: "New chat message",
    what: "Nudges the other party when a message arrives and they are not online.",
    transactional: false,
    variables: [
      { name: "recipientName", label: "Recipient's name", example: "Aarav Shah" },
      { name: "senderName", label: "Sender's name", example: "Dr Meera Rao" },
      { name: "senderRole", label: "Sender's role", example: "tutor" },
      { name: "preview", label: "Message preview", example: "Could we move Thursday to 5pm?" },
      { name: "threadUrl", label: "Link to the thread", example: "https://www.ibgram.com/student/messages/" },
    ],
  },
  {
    key: "chat.unlocked",
    label: "Chat unlocked after payment",
    what: "A captured payment opens the thread for good. Sent to both sides.",
    transactional: true,
    variables: [
      { name: "recipientName", label: "Recipient's name", example: "Aarav Shah" },
      { name: "otherPartyName", label: "The other party", example: "Dr Meera Rao" },
      { name: "viewerRole", label: "Who is reading it (student or tutor)", example: "student" },
      { name: "amount", label: "Amount paid", example: "₹12,000" },
    ],
  },
  {
    key: "tutor.profile-reminder",
    label: "Unfinished tutor profile",
    what: "Weekly nudge to a tutor who signed up and never submitted a profile.",
    transactional: false,
    variables: [
      NAME,
      { name: "reminderNumber", label: "Which reminder", example: "1" },
      { name: "signedUpOn", label: "Signed up on", example: "4 March 2026" },
    ],
  },
  {
    /**
     * The second nudge is a separate key, not a variant of the one above.
     *
     * `tutor.profile-reminder.2` is named by `src/lib/automation/actions.ts`
     * and by the seeded starter rule "Tutor profile reminder (7 days)", which
     * is in the live database. Leaving it off this list would mean one of the
     * mails this console claims to manage could not be opened or edited here
     * at all — the same class of invisible gap as the spelling bug above.
     */
    key: "tutor.profile-reminder.2",
    label: "Unfinished tutor profile (second nudge)",
    what: "The last nudge, a week after signup. Same body as the first, worded as a final reminder.",
    transactional: false,
    variables: [
      NAME,
      { name: "reminderNumber", label: "Which reminder", example: "2" },
      { name: "signedUpOn", label: "Signed up on", example: "4 March 2026" },
    ],
  },
  {
    key: "payment.receipt",
    label: "Payment receipt",
    what: "Razorpay captured a payment. This is the customer's invoice.",
    transactional: true,
    variables: [
      { name: "customerName", label: "Customer's name", example: "Aarav Shah" },
      { name: "orderId", label: "Invoice number", example: "order_PqR12stU" },
      { name: "amount", label: "Amount paid", example: "₹12,000" },
      { name: "paidOn", label: "Payment date", example: "4 March 2026" },
      { name: "tutorName", label: "Tutor", example: "Dr Meera Rao" },
      { name: "description", label: "Paid for", example: "8 sessions of IB DP Physics HL" },
      { name: "method", label: "Payment method", example: "UPI" },
      { name: "transactionId", label: "Transaction id", example: "pay_PqR12stU" },
    ],
  },
  {
    key: "invoice.issued",
    label: "Invoice issued",
    what: "Staff issued an invoice from /admin/invoices. Sent to the payer (the parent when one is recorded, otherwise the student).",
    transactional: true,
    variables: [
      NAME,
      { name: "number", label: "Invoice number", example: "IBG-2026-0042" },
      { name: "amount", label: "Amount due", example: "₹12,000.00" },
      { name: "dueOn", label: "Due date", example: "15 December 2026" },
      { name: "ctaHref", label: "Link to pay or view", example: "https://www.ibgram.com/student/payments/" },
    ],
  },
  {
    key: "automation.generic",
    label: "Generic notice",
    what: "The catch-all: a heading, one paragraph and an optional button. Every event with no bespoke body falls back to this.",
    transactional: false,
    variables: [
      { name: "heading", label: "Heading", example: "Your tuition package is running low" },
      NAME,
      { name: "body", label: "Body", example: "There are two sessions left on your current package." },
      { name: "ctaHref", label: "Button link", example: "https://www.ibgram.com/student/payments/" },
      { name: "ctaLabel", label: "Button label", example: "View my package" },
    ],
  },
  {
    key: "class.reminder",
    label: "Class and demo reminder",
    what: "Sent before a class or demo, to people who have not switched reminder emails off.",
    transactional: false,
    variables: [
      NAME,
      { name: "heading", label: "Heading", example: "Your class starts within the hour" },
      { name: "subject", label: "Subject", example: "IB DP Physics HL" },
      { name: "when", label: "Start time, in the reader's zone", example: "Wed, 2 Dec 2026, 4:30 PM (Asia/Kolkata)" },
      { name: "joinUrl", label: "Classroom link", example: "https://www.ibgram.com/studio/abc123/" },
    ],
  },
  {
    key: "demo.booked",
    label: "Free demo booked (classroom)",
    what: "Sent to both sides when a family or the demo desk books a classroom demo. May carry a new account's password.",
    transactional: true,
    variables: [
      NAME,
      { name: "heading", label: "Heading", example: "Your demo class is booked" },
      { name: "lead", label: "Opening sentence", example: "Your free demo with Dr Meera Rao is booked." },
      { name: "subject", label: "Subject", example: "IB DP Physics HL" },
      { name: "when", label: "Start time", example: "Wed, 2 Dec 2026, 4:30 PM (Asia/Kolkata)" },
      { name: "minutes", label: "Length in minutes", example: "60" },
      { name: "url", label: "Classroom link", example: "https://www.ibgram.com/studio/abc123/" },
      { name: "loginEmail", label: "New account's login email", example: "student@example.com" },
      { name: "password", label: "New account's password", example: "Xk28fqRa" },
      { name: "loginDetails", label: "Login block, new accounts only (text body)", example: "Login: student@example.com" },
      { name: "loginDetailsHtml", label: "Login block, new accounts only (HTML body)", example: "<p>Login: student@example.com</p>" },
    ],
  },
  {
    key: "review.requested",
    label: "Review request",
    what: "Asks a student for a review after a class. The link works once.",
    transactional: false,
    variables: [
      NAME,
      { name: "tutorName", label: "Tutor", example: "Dr Meera Rao" },
      { name: "subject", label: "Class subject", example: "IB DP Physics HL" },
      { name: "days", label: "Days the link still works", example: "30" },
      { name: "ctaHref", label: "Review form link", example: "https://www.ibgram.com/review/meera-rao/" },
    ],
  },
  {
    key: "parent.credentials",
    label: "Parent login details",
    what: "Staff invited a parent from a family record. Carries the temporary password.",
    transactional: true,
    variables: [
      NAME,
      { name: "familyName", label: "Family", example: "The Shah family" },
      { name: "email", label: "Login email", example: "parent@example.com" },
      { name: "password", label: "Password", example: "Xk28fqRa" },
    ],
  },
  {
    key: "student.digest",
    label: "Weekly digest (students)",
    what: "Monday's summary of last week and the week ahead, to students who chose the digest in their notification settings.",
    transactional: false,
    variables: digestVariables(
      [
        "3 classes last week: 2 completed, 1 cancelled.",
        "Attendance last week: 100%.",
        "Coming up: IB DP Physics HL with Dr Meera Rao — Wed, 2 Dec 2026, 4:30 PM IST.",
      ],
      "https://www.ibgram.com/student",
    ),
  },
  {
    key: "tutor.digest",
    label: "Weekly digest (tutors)",
    what: "Monday's summary of last week's classes, earnings, new requests and what still needs the tutor, to tutors who chose the digest.",
    transactional: false,
    variables: digestVariables(
      ["4 classes taught.", "₹12,000.00 earned.", "1 class still needs a lesson note"],
      "https://www.ibgram.com/tutor",
    ),
  },
  {
    key: "resources.seat.invite",
    label: "Team licence: learner invitation",
    what: "A teacher, school or study group added a learner to a Resources licence. Carries the learner's private join link.",
    transactional: true,
    variables: [
      { name: "teacher", label: "Teacher or buyer", example: "Ms Priya Rao" },
      { name: "licence", label: "Licence", example: "Tutor licence" },
      { name: "course", label: "Course", example: "MYP 5 Extended Mathematics" },
      { name: "email", label: "Learner's email", example: "aarav@example.com" },
      { name: "until", label: "Link works until", example: "5 January 2027" },
      { name: "ctaHref", label: "Private join link", example: "https://www.ibgram.com/join/abc123/" },
    ],
  },
  {
    key: "resources.licence.renewal",
    label: "Team licence: renewal reminder",
    what: "Once, 14 days before a Resources team licence ends, to its owner.",
    transactional: false,
    variables: RENEW_VARIABLES,
  },
  {
    key: "resources.licence.ended",
    label: "Team licence: ended",
    what: "Once, when a Resources team licence has ended, to its owner.",
    transactional: false,
    variables: RENEW_VARIABLES,
  },
  {
    key: "resources.org.code",
    label: "School check: email code",
    what: "A school or institute applying for the School plan asked for the code that proves its official email.",
    transactional: true,
    variables: [
      { name: "org", label: "Organisation", example: "Green Valley International School" },
      { name: "code", label: "6-digit code", example: "482913" },
    ],
  },
  {
    key: "resources.org.approved",
    label: "School check: approved",
    what: "Staff approved a school's proof; it can now buy School and Tutor plans.",
    transactional: true,
    variables: [
      { name: "org", label: "Organisation", example: "Green Valley International School" },
      { name: "ctaHref", label: "Resources link", example: "https://www.ibgram.com/resources/" },
    ],
  },
  {
    key: "resources.org.rejected",
    label: "School check: not approved",
    what: "Staff rejected a school's proof, with the reason the applicant reads.",
    transactional: true,
    variables: [
      { name: "org", label: "Organisation", example: "Green Valley International School" },
      { name: "note", label: "Reason the applicant reads", example: "The document does not name the school." },
      { name: "ctaHref", label: "Application link", example: "https://www.ibgram.com/licences/apply/" },
    ],
  },
  {
    key: "resources.pay.request",
    label: "Pay link: request to a parent",
    what: "A student asked a parent to pay for a resource and gave the parent's email. Carries the pay link; the parent needs no account.",
    transactional: true,
    variables: [
      { name: "student", label: "Student's first name", example: "Aarav" },
      { name: "parent", label: "Parent's name (if given)", example: "Mum" },
      { name: "course", label: "Course", example: "MYP 5 Extended Mathematics" },
      { name: "access", label: "Access length", example: "1 year" },
      { name: "message", label: "Student's note", example: "This is the one my teacher recommended." },
      { name: "until", label: "Link works until", example: "24 December 2026" },
      { name: "ctaHref", label: "Pay link", example: "https://www.ibgram.com/pay/abc123/" },
    ],
  },
  {
    key: "resources.pay.paid",
    label: "Pay link: paid, to the student",
    what: "Someone paid a student's pay link; tells the student it is open.",
    transactional: true,
    variables: [
      { name: "name", label: "Student's first name", example: "Aarav" },
      { name: "payer", label: "Who paid (if they gave a name)", example: "Neha Shah" },
      { name: "course", label: "Course", example: "MYP 5 Extended Mathematics" },
      { name: "ctaHref", label: "Course link", example: "https://www.ibgram.com/student/resources/myp-5-extended-maths/" },
    ],
  },
] as const;

export function builtInTemplate(key: string): BuiltInTemplate | null {
  return BUILT_IN_TEMPLATES.find((template) => template.key === key) ?? null;
}

export const TEMPLATE_LIMITS = {
  keyMax: 60,
  subjectMin: 3,
  subjectMax: 200,
  bodyMin: 10,
  bodyMax: 60_000,
  /** Matches `requireConfirmed`, which refuses anything shorter. */
  reasonMin: 8,
} as const;

/* -------------------------------------------------------------------------- */
/* Variables                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Narrow the `variables` Json column.
 *
 * Declared shape, not inferred: a row may have been written by an older build
 * or edited in psql, and typing the column as `TemplateVariable[]` would be an
 * assertion about data nothing has checked. An entry missing a `name` is
 * dropped rather than rendered, because a picker button that inserts
 * `{{undefined}}` writes a placeholder that can never be filled.
 */
export function readVariables(value: unknown): TemplateVariable[] {
  if (!Array.isArray(value)) return [];
  const out: TemplateVariable[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    // The sender's placeholder pattern allows word characters, dots and
    // hyphens; a leading letter is this file's own guard against junk rows.
    if (!/^[A-Za-z][\w.-]{0,40}$/.test(name)) continue;
    if (out.some((existing) => existing.name === name)) continue;
    out.push({
      name,
      label: typeof record.label === "string" && record.label.trim() ? record.label.trim() : name,
      example: typeof record.example === "string" ? record.example : "",
    });
  }
  return out;
}

export function exampleValues(variables: readonly TemplateVariable[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const variable of variables) values[variable.name] = variable.example;
  return values;
}

/** The sender's own pattern, copied so the preview cannot disagree with it. */
const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/**
 * Fill `{{name}}` from the values given.
 *
 * An unknown placeholder becomes an EMPTY STRING, which is what `fill` in
 * `src/lib/notifications/templates.ts` does on a real send. Leaving the
 * literal `{{firstName}}` in the preview would read better and be a lie: the
 * customer gets "Hi ,". So the preview shows the bare sentence, and
 * `unknownPlaceholders` is what makes the cause visible — in the editor, where
 * somebody can act on it, rather than in the rendered body.
 */
export function substitute(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (_whole, name: string) => values[name] ?? "");
}

/** Placeholders the template uses but has not declared. */
export function unknownPlaceholders(
  text: string,
  variables: readonly TemplateVariable[],
): string[] {
  const declared = new Set(variables.map((variable) => variable.name));
  const found = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (!declared.has(name)) found.add(name);
  }
  return [...found].sort();
}

/* -------------------------------------------------------------------------- */
/* Drafts                                                                     */
/* -------------------------------------------------------------------------- */

export type TemplateDraft = {
  key: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  variables: TemplateVariable[];
};

export type Rendered = { subject: string; html: string; text: string };

/**
 * What this draft produces with the example values.
 *
 * Used by the live preview AND by the send-to-self test, deliberately the same
 * function: a preview produced one way and a test email produced another is a
 * preview that can be wrong about the thing it exists to show.
 */
export function renderDraft(draft: TemplateDraft): Rendered {
  const values = exampleValues(draft.variables);
  return {
    subject: substitute(draft.subject, values),
    html: substitute(draft.bodyHtml, values),
    text: substitute(draft.bodyText, values),
  };
}

/** Why this draft cannot be saved, or null. */
export function draftProblem(draft: TemplateDraft): string | null {
  if (!/^[a-z][a-z0-9._-]{1,59}$/.test(draft.key)) {
    return "A template key is lower-case, dotted, and matches a key the sender knows — pick one from the list.";
  }
  const subject = draft.subject.trim();
  if (subject.length < TEMPLATE_LIMITS.subjectMin) {
    return `Give it a subject of at least ${TEMPLATE_LIMITS.subjectMin} characters.`;
  }
  if (subject.length > TEMPLATE_LIMITS.subjectMax) {
    return `Keep the subject under ${TEMPLATE_LIMITS.subjectMax} characters — inboxes truncate it anyway.`;
  }
  if (draft.bodyHtml.trim().length < TEMPLATE_LIMITS.bodyMin) {
    return "The HTML body is empty.";
  }
  if (draft.bodyHtml.length > TEMPLATE_LIMITS.bodyMax || draft.bodyText.length > TEMPLATE_LIMITS.bodyMax) {
    return `Keep each body under ${TEMPLATE_LIMITS.bodyMax} characters.`;
  }
  if (draft.bodyText.trim().length < TEMPLATE_LIMITS.bodyMin) {
    // Not cosmetic: a mail with no text part is scored as spam by most filters,
    // and this project has already been in the SES sandbox once.
    return "The plain-text body is empty. A mail with no text part gets filtered.";
  }
  return null;
}

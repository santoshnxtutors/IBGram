/**
 * Email bodies. One function per message: returns { subject, html, text }
 * ready to spread into sendGuardedEmail().
 */
import { emailLayout } from "@/lib/mail";

/**
 * Whether a class link is a Google Meet, as opposed to an IBGram Studio room.
 *
 * Demos accepted since the Studio shipped get a /studio/ link with no calendar
 * event behind it. Their emails still said "Join Google Meet" and "The invite is
 * in your calendar" — a family went looking for an invite that never existed.
 */
const isMeetLink = (url: string) => /^https:\/\/meet\.google\.com\//.test(url);


const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0;"><tr><td style="background:#0f766e;border-radius:8px;">
   <a href="${href}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${label}</a>
   </td></tr></table>`;

const p = (html: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${html}</p>`;

/** Sent when an admin creates a tutor login from the admin panel. */
export function tutorCredentialsEmail(input: { name: string; email: string; password: string }) {
  const loginUrl = `${SITE_URL}/login`;
  const firstName = input.name.split(" ")[0] || "there";

  const html = emailLayout(
    "Your IB Gram tutor account is ready",
    p(`Hi ${esc(firstName)},`) +
      p("We've created your tutor account on IB Gram. You can sign in now and your profile goes live as soon as you've reviewed it.") +
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Your login details</p>
           <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Email:</strong> ${esc(input.email)}</p>
           <p style="margin:0;font-size:15px;color:#111827;"><strong>Password:</strong> <code style="background:#eef2f7;padding:2px 6px;border-radius:4px;">${esc(input.password)}</code></p>
         </td></tr>
       </table>` +
      button(loginUrl, "Log in to your dashboard") +
      p("For your security, please change this password after your first login — you can do it from <strong>Settings</strong> in your dashboard.") +
      p("Once you're in, add your subjects, experience and availability so students can find you."),
  );

  const text = [
    `Hi ${firstName},`,
    "",
    "We've created your tutor account on IB Gram.",
    "",
    `Email: ${input.email}`,
    `Password: ${input.password}`,
    "",
    `Log in: ${loginUrl}`,
    "",
    "Please change this password after your first login from Settings in your dashboard.",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: "Your IB Gram tutor login details", html, text };
}

/** Sent when an admin creates a student login from the admin panel. */
export function studentCredentialsEmail(input: { name: string; email: string; password: string }) {
  const loginUrl = `${SITE_URL}/login`;
  const firstName = input.name.split(" ")[0] || "there";

  const html = emailLayout(
    "Your IB Gram student account is ready",
    p(`Hi ${esc(firstName)},`) +
      p("The IB Gram team has set up your student account. Sign in to see your tutors, book demo classes and chat with them.") +
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Your login details</p>
           <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Email:</strong> ${esc(input.email)}</p>
           <p style="margin:0;font-size:15px;color:#111827;"><strong>Password:</strong> <code style="background:#eef2f7;padding:2px 6px;border-radius:4px;">${esc(input.password)}</code></p>
         </td></tr>
       </table>` +
      button(loginUrl, "Log in to your dashboard") +
      p("For your security, please change this password after your first login — you can do it from <strong>Settings</strong> in your dashboard."),
  );

  const text = [
    `Hi ${firstName},`,
    "",
    "The IB Gram team has set up your student account.",
    "",
    `Email: ${input.email}`,
    `Password: ${input.password}`,
    "",
    `Log in: ${loginUrl}`,
    "",
    "Please change this password after your first login from Settings in your dashboard.",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: "Your IB Gram student login details", html, text };
}

const fmt = (d: Date) =>
  d.toLocaleString("en-IN", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Admin scheduled a demo: sent to the student and the tutor. */
export function demoScheduledEmail(input: {
  recipientName: string;
  otherPartyName: string;
  viewerRole: "student" | "tutor";
  subject: string;
  scheduledAt: Date;
  meetLink: string | null;
  credentials?: { email: string; password: string } | null;
}) {
  const withWhom =
    input.viewerRole === "student"
      ? `with <strong>${esc(input.otherPartyName)}</strong>`
      : `with your student <strong>${esc(input.otherPartyName)}</strong>`;

  const creds = input.credentials
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Your new account</p>
           <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Email:</strong> ${esc(input.credentials.email)}</p>
           <p style="margin:0;font-size:15px;color:#111827;"><strong>Password:</strong> <code style="background:#eef2f7;padding:2px 6px;border-radius:4px;">${esc(input.credentials.password)}</code></p>
         </td></tr>
       </table>` +
      p("Please change this password after your first login.")
    : "";

  const html = emailLayout(
    "Your demo class is scheduled",
    p(`Hi ${esc(input.recipientName.split(" ")[0])},`) +
      p(`A demo class ${withWhom} has been scheduled for you.`) +
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Subject:</strong> ${esc(input.subject)}</p>
           <p style="margin:0;font-size:15px;color:#111827;"><strong>When:</strong> ${fmt(input.scheduledAt)}</p>
         </td></tr>
       </table>` +
      (input.meetLink
        ? isMeetLink(input.meetLink)
          ? button(input.meetLink, "Join Google Meet") +
            p(`The invite is in your calendar. Link: <a href="${input.meetLink}" style="color:#0f766e;">${input.meetLink}</a>`)
          : button(input.meetLink, "Join the class") +
            p(`The class runs in the IB Gram classroom. It opens a few minutes before the start. Link: <a href="${input.meetLink}" style="color:#0f766e;">${input.meetLink}</a>`)
        : p("We'll email the Google Meet link shortly.")) +
      creds,
  );

  const text = [
    `Hi ${input.recipientName.split(" ")[0]},`,
    "",
    `A demo class with ${input.otherPartyName} has been scheduled.`,
    "",
    `Subject: ${input.subject}`,
    `When: ${fmt(input.scheduledAt)}`,
    input.meetLink ? `${isMeetLink(input.meetLink) ? "Join Google Meet" : "Join the class"}: ${input.meetLink}` : "",
    input.credentials ? `\nLogin: ${input.credentials.email}\nPassword: ${input.credentials.password}` : "",
    "",
    "- IB Gram",
  ].join("\n");
  return { subject: `Demo scheduled: ${input.subject} on ${fmt(input.scheduledAt)}`, html, text };
}

/**
 * Nudge the other party when a new chat message arrives.
 *
 * The sender typed both their name and the preview, so both are escaped in the
 * HTML. Raw, a message like `<a href="...">Join the class</a>` showed as text in
 * the app but arrived as a live link in a mail sent from our own domain.
 */
export function newMessageEmail(input: {
  recipientName: string;
  senderName: string;
  senderRole: "student" | "tutor";
  preview: string;
  threadUrl: string;
}) {
  const who = input.senderRole === "tutor" ? "your tutor" : "your student";
  const html = emailLayout(
    `New message from ${esc(input.senderName)}`,
    p(`Hi ${esc(input.recipientName.split(" ")[0])},`) +
      p(`You have a new message from ${who}, <strong>${esc(input.senderName)}</strong>.`) +
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border-left:3px solid #0f766e;border-radius:6px;">
         <tr><td style="padding:14px 18px;">
           <p style="margin:0;font-size:15px;line-height:1.6;color:#374151;white-space:pre-line;">${esc(input.preview)}</p>
         </td></tr>
       </table>` +
      button(input.threadUrl, "Reply in your dashboard") +
      p("Replies sent from your dashboard reach them straight away."),
  );
  const text = [
    `Hi ${input.recipientName.split(" ")[0]},`,
    "",
    `New message from ${input.senderName}:`,
    "",
    input.preview,
    "",
    `Reply here: ${input.threadUrl}`,
    "",
    "- IB Gram",
  ].join("\n");
  return { subject: `New message from ${input.senderName}`, html, text };
}

/** A captured payment opens the thread with that tutor for good: sent to both sides. */
export function chatUnlockedEmail(input: {
  recipientName: string;
  otherPartyName: string;
  viewerRole: "student" | "tutor";
  amount: string;
  credentials?: { email: string; password: string } | null;
}) {
  const threadUrl = `${SITE_URL}/${input.viewerRole}/messages/`;
  const lead =
    input.viewerRole === "student"
      ? `Your payment of <strong>${input.amount}</strong> went through, and your chat with <strong>${esc(input.otherPartyName)}</strong> is now open for good.`
      : `<strong>${esc(input.otherPartyName)}</strong> has paid for tutoring with you (<strong>${input.amount}</strong>). Your chat with them is now open.`;

  const creds = input.credentials
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Your new account</p>
           <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Email:</strong> ${esc(input.credentials.email)}</p>
           <p style="margin:0;font-size:15px;color:#111827;"><strong>Password:</strong> <code style="background:#eef2f7;padding:2px 6px;border-radius:4px;">${esc(input.credentials.password)}</code></p>
         </td></tr>
       </table>` + p("Please change this password after your first login.")
    : "";

  const html = emailLayout(
    "Your tutor chat is open",
    p(`Hi ${esc(input.recipientName.split(" ")[0])},`) +
      p(lead) +
      button(threadUrl, "Open the chat") +
      creds +
      p("Messages sent from your dashboard arrive by email too, so nothing gets missed."),
  );

  const text = [
    `Hi ${input.recipientName.split(" ")[0]},`,
    "",
    input.viewerRole === "student"
      ? `Your payment of ${input.amount} went through. Your chat with ${input.otherPartyName} is now open for good.`
      : `${input.otherPartyName} has paid for tutoring with you (${input.amount}). Your chat with them is now open.`,
    "",
    `Open the chat: ${threadUrl}`,
    input.credentials ? `\nLogin: ${input.credentials.email}\nPassword: ${input.credentials.password}` : "",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: `Your chat with ${input.otherPartyName} is open`, html, text };
}

/**
 * Sent to a tutor who created an account but never submitted a profile, so they are invisible
 * to families. Repeats weekly until they either finish the profile or ask to stop.
 *
 * `reminderNumber` changes the tone rather than the facts: the first note assumes they simply
 * got busy, later ones are shorter and say plainly that nothing happens until the profile
 * exists. Nobody needs the same paragraph five weeks running.
 */
export function tutorProfileReminderEmail(input: { name: string; reminderNumber: number; signedUpOn?: string }) {
  const profileUrl = `${SITE_URL}/tutor/profile`;
  const firstName = input.name.split(" ")[0] || "there";
  const later = input.reminderNumber > 1;

  const opening = later
    ? p(`Hi ${esc(firstName)}, your IB Gram tutor profile is still unfinished, so families searching for a tutor cannot see you yet.`)
    : p(`Hi ${esc(firstName)},`) +
      p(
        `Thanks for signing up as a tutor on IB Gram${input.signedUpOn ? ` on ${input.signedUpOn}` : ""}. Your account is active, but you have not submitted your tutor profile yet — and until you do, you will not appear to families looking for a tutor.`,
      );

  const html = emailLayout(
    "Finish your tutor profile to go live",
    opening +
      p("It takes about ten minutes. You will need:") +
      `<ul style="margin:0 0 14px 18px;padding:0;font-size:15px;line-height:1.7;color:#374151;">
         <li>The curriculums you teach — IB PYP, MYP, DP, CP, Cambridge IGCSE or Edexcel</li>
         <li>Your subjects and the levels you take them to, HL or SL</li>
         <li>Your city, and whether you teach at home, online or both</li>
         <li>A short note on your experience and how you teach</li>
       </ul>` +
      button(profileUrl, "Complete my tutor profile") +
      p(
        "Once it is submitted our team reviews it, and your profile goes live on the site after that. Matching is by syllabus and level, so the more precisely you fill it in, the better the enquiries you get.",
      ) +
      p(
        `If you no longer want to tutor with us, just reply to this email and we will close your account — we will stop emailing you either way.`,
      ),
  );

  const text = [
    later
      ? `Hi ${firstName}, your IB Gram tutor profile is still unfinished, so families cannot see you yet.`
      : `Hi ${firstName},`,
    "",
    later
      ? ""
      : "Thanks for signing up as a tutor on IB Gram. Your account is active, but you have not submitted your tutor profile yet - and until you do, you will not appear to families looking for a tutor.",
    "",
    "It takes about ten minutes. You will need:",
    "  - The curriculums you teach (IB PYP, MYP, DP, CP, Cambridge IGCSE or Edexcel)",
    "  - Your subjects and levels, HL or SL",
    "  - Your city, and whether you teach at home, online or both",
    "  - A short note on your experience and how you teach",
    "",
    `Complete your profile: ${profileUrl}`,
    "",
    "Once submitted, our team reviews it and your profile goes live after that.",
    "",
    "If you no longer want to tutor with us, reply to this email and we will close your account.",
    "",
    "- IB Gram",
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n");

  return {
    subject: later ? "Your IB Gram tutor profile is still unfinished" : "Finish your IB Gram tutor profile to go live",
    html,
    text,
  };
}

/**
 * HTML-escapes text a person typed (name, note, message) before it goes into an
 * email body. Used above it as well; the functions only run once the module has loaded.
 * Exported because some email bodies are built in other files (the parent invite,
 * the editable template rows), and they should escape the same way, not keep a copy.
 */
export const esc = (value: string) =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** Sent to the customer the moment Razorpay captures their payment: receipt plus the invoice. */
export function paymentReceiptEmail(input: {
  customerName: string;
  orderId: string;
  amount: string;
  paidOn: string;
  tutorName?: string | null;
  description?: string | null;
  method?: string | null;
  transactionId?: string | null;
}) {
  const firstName = input.customerName.split(" ")[0] || "there";
  const invoiceUrl = `${SITE_URL}/payment/?order_id=${encodeURIComponent(input.orderId)}`;
  const rows = [
    ["Invoice number", input.orderId],
    ["Payment date", input.paidOn],
    ["Paid for", input.description || "IB / IGCSE tutoring services"],
    ["Tutor", input.tutorName],
    ["Payment method", input.method],
    ["Transaction ID", input.transactionId],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  const html = emailLayout(
    "Payment received - thank you!",
    p(`Hi ${esc(firstName)},`) +
      p(
        `We've received your payment of <strong>${esc(input.amount)}</strong>${
          input.tutorName ? ` for sessions with <strong>${esc(input.tutorName)}</strong>` : ""
        }. Your invoice is below, and you can download it as a PDF any time from the link.`,
      ) +
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
         <tr><td style="padding:16px 18px;">
           <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Invoice</p>
           ${rows
             .map(
               ([term, value]) =>
                 `<p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>${term}:</strong> ${esc(value)}</p>`,
             )
             .join("")}
           <p style="margin:12px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;font-size:17px;color:#111827;"><strong>Amount paid: ${esc(input.amount)}</strong></p>
         </td></tr>
       </table>` +
      button(invoiceUrl, "View & download invoice (PDF)") +
      p("Keep this email for your records. If anything looks wrong, just reply and we'll sort it out."),
  );

  const text = [
    `Hi ${firstName},`,
    "",
    `We've received your payment of ${input.amount}${input.tutorName ? ` for sessions with ${input.tutorName}` : ""}.`,
    "",
    ...rows.map(([term, value]) => `${term}: ${value}`),
    `Amount paid: ${input.amount}`,
    "",
    `Download your invoice: ${invoiceUrl}`,
    "",
    "Keep this email for your records. If anything looks wrong, just reply to this email.",
    "",
    "IB Gram",
  ].join("\n");

  return { subject: `Payment received - invoice ${input.orderId}`, html, text };
}

/* -------------------------------------------------------------------------- */
/* Automation emails                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The body an automation rule sends.
 *
 * One builder rather than four hand-written templates, for a reason the plan
 * states itself: Phase 7 turns the hardcoded email functions above into
 * editable rows with a variable picker and a preview. Writing four more
 * bespoke functions now would be writing them twice. This takes a heading,
 * some paragraphs and an optional button — which is exactly the shape those
 * rows will hold, so the migration is a copy rather than a rewrite.
 *
 * It exists because four of the seven starter rules named template keys that
 * had no implementation. Every one of them failed at send with `No email
 * template "<key>"`, so four of the seven shipped rules were inert and their
 * only action could never succeed.
 */
export function automationEmail(input: {
  heading: string;
  greetingName?: string | null;
  paragraphs: string[];
  cta?: { href: string; label: string };
  /** Appended verbatim; already-escaped HTML only. */
  footerNote?: string;
}): { subject: string; html: string; text: string } {
  const firstName = (input.greetingName ?? "").trim().split(" ")[0] || "there";
  const greeting = `Hi ${esc(firstName)},`;

  const bodyHtml =
    p(greeting) +
    input.paragraphs.map((line) => p(esc(line))).join("") +
    (input.cta ? button(input.cta.href, input.cta.label) : "") +
    (input.footerNote ? p(input.footerNote) : "");

  const text = [
    greeting,
    "",
    ...input.paragraphs.flatMap((line) => [line, ""]),
    ...(input.cta ? [`${input.cta.label}: ${input.cta.href}`, ""] : []),
    "- IB Gram",
  ].join("\n");

  return { subject: input.heading, html: emailLayout(input.heading, bodyHtml), text };
}

/**
 * The emailed second step of an admin sign-in (src/app/admin/_lib/admin-otp.ts).
 * The IP comes off the request headers, so it is escaped like anything typed.
 */
export function adminSignInCodeEmail(input: { code: string; ip: string; requestedAt: Date }) {
  const when = fmt(input.requestedAt);
  const html = emailLayout(
    "Your admin sign-in code",
    p("Enter this code to finish signing in to the IB Gram admin panel:") +
      `<p style="margin:18px 0;font-size:32px;font-weight:700;letter-spacing:8px;color:#111827;font-family:Consolas,Menlo,monospace;">${esc(input.code)}</p>` +
      p("It expires in 10 minutes and works once.") +
      p(`Requested on ${esc(when)} (India time) from IP address ${esc(input.ip)}.`) +
      p("<strong>If this was not you, change your admin password.</strong> Whoever asked for this code typed it correctly."),
  );

  const text = [
    "Enter this code to finish signing in to the IB Gram admin panel:",
    "",
    input.code,
    "",
    "It expires in 10 minutes and works once.",
    `Requested on ${when} (India time) from IP address ${input.ip}.`,
    "",
    "If this was not you, change your admin password. Whoever asked for this code typed it correctly.",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: "Your IB Gram admin sign-in code", html, text };
}

/* -------------------------------------------------------------------------- */
/* Built-ins behind editable templates: reminders, demos, reviews, parents    */
/* -------------------------------------------------------------------------- */

/** A class or demo reminder (src/lib/sessions/reminders.ts). */
export function classReminderEmail(input: {
  name: string;
  heading: string;
  subject: string;
  when: string;
  joinUrl: string | null;
}) {
  const first = input.name.split(" ")[0] || "there";

  const html = emailLayout(
    esc(input.heading),
    p(`Hi ${esc(first)},`) +
      p(`<strong>${esc(input.subject)}</strong>, ${esc(input.when)}.`) +
      (input.joinUrl
        ? p(`<a href="${esc(input.joinUrl)}" style="color:#0f766e;font-weight:600;">Join the class</a>`)
        : ""),
  );

  const text = [
    `Hi ${first},`,
    "",
    `${input.subject}, ${input.when}.`,
    input.joinUrl ? `\nJoin: ${input.joinUrl}` : "",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: `${input.heading}: ${input.subject}`, html, text };
}

const line = (label: string, value: string) =>
  `<p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>${label}:</strong> ${value}</p>`;
const box = (html: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;"><tr><td style="padding:16px 18px;">${html}</td></tr></table>`;

/** A new account's first password, as the demo email states it. */
export function demoLoginDetails(credentials: { email: string; password: string } | null) {
  if (!credentials) return { html: "", text: "" };
  return {
    html:
      box(line("Login email", esc(credentials.email)) + line("Password", `<code>${esc(credentials.password)}</code>`)) +
      p("Please change this password after your first login."),
    text: `Login: ${credentials.email}\nPassword: ${credentials.password}`,
  };
}

/**
 * A booked demo, to the family or the tutor (src/lib/studio/demo-booking.ts).
 *
 * Its own body rather than `demoScheduledEmail`, which is written for a Meet:
 * its button says "Join Google Meet" and it promises a calendar invite. Both
 * would be false here, and the first sends the family to a second room.
 * Escaped: the subject and both names are typed by people.
 */
export function demoBookedEmail(input: {
  name: string;
  heading: string;
  lead: string;
  subject: string;
  when: string;
  minutes: string;
  url: string;
  credentials: { email: string; password: string } | null;
}) {
  const first = input.name.split(" ")[0] || "there";
  const opens = "The classroom opens ten minutes before the start. It is the same link as on your dashboard.";
  const login = demoLoginDetails(input.credentials);

  const html = emailLayout(
    esc(input.heading),
    p(`Hi ${esc(first)},`) +
      p(esc(input.lead)) +
      box(
        line("Subject", esc(input.subject)) +
          line("When", esc(input.when)) +
          line("Length", `${esc(input.minutes)} minutes`),
      ) +
      button(esc(input.url), "Open the classroom") +
      p(opens) +
      login.html,
  );

  const text = [
    `Hi ${first},`,
    "",
    input.lead,
    "",
    `Subject: ${input.subject}`,
    `When: ${input.when}`,
    `Length: ${input.minutes} minutes`,
    "",
    `Open the classroom: ${input.url}`,
    opens,
    login.text ? `\n${login.text}` : "",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: `Demo booked: ${input.subject}, ${input.when}`, html, text };
}

/** The ask after a class (src/lib/reviews/requests.ts). */
export function reviewRequestEmail(input: {
  name: string;
  tutorName: string;
  subject: string;
  days: string;
  ctaHref: string;
}) {
  return {
    ...automationEmail({
      // Fixed: `emailLayout` puts the heading into the HTML unescaped, and the
      // tutor's name is text the tutor typed. The paragraphs are escaped.
      heading: "How was your class?",
      greetingName: input.name || null,
      paragraphs: [
        `You recently had ${input.subject ? `a ${input.subject} class` : "a class"} with ${input.tutorName} on IB Gram. If you have a minute, a short review helps other families choose well, and your tutor reads every one.`,
        `The button opens the review form with your class already attached, so there is nothing to sign in to. The link works once and stops working in ${input.days} days.`,
      ],
      cta: { href: input.ctaHref, label: "Write my review" },
    }),
    // A header, not HTML: the name is safe here.
    subject: `How was your class with ${input.tutorName}?`,
  };
}

/** A parent account staff created (src/app/admin/_lib/families.ts). */
export function parentCredentialsEmail(input: { name: string; familyName: string; email: string; password: string }) {
  return {
    subject: `Your IB Gram parent account for ${input.familyName}`,
    html: emailLayout(
      "Your IB Gram parent account",
      `<p>Hello ${esc(input.name)},</p>
       <p>An IB Gram coordinator has set up a parent account for <strong>${esc(input.familyName)}</strong>, so you can see your children's demos, sessions and payments in one place.</p>
       <p>Sign in with:</p>
       <p><strong>Email:</strong> ${esc(input.email)}<br/>
          <strong>Temporary password:</strong> <code>${esc(input.password)}</code></p>
       <p>Please change the password the first time you sign in.</p>`,
    ),
    text: `Hello ${input.name},\n\nAn IB Gram coordinator has set up a parent account for ${input.familyName}.\n\nEmail: ${input.email}\nTemporary password: ${input.password}\n\nPlease change it the first time you sign in.`,
  };
}

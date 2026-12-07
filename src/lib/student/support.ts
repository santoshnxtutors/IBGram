/**
 * Student-side messaging, support and contact-safety rules, as pure functions.
 *
 * studentplan.md §S4. Four things live here and nothing else:
 *
 *   1. **Who may see which thread.** This is a security boundary, not a
 *      presentation detail, which is why it is a function over plain rows with
 *      a test for every negative case. The failure mode is a parent reading a
 *      conversation they were never given, and that is not a bug report, it is
 *      a complaint.
 *   2. **The one support thread.** Gap G6: `Conversation` is
 *      `@@unique([studentId, tutorId])` — there is no third seat, so reaching
 *      operations happens on WhatsApp, off the record. `Thread` has seats, so
 *      "Message IBGram" becomes a row like any other.
 *   3. **Contact flagging.** A phone number or email swapped in a tutoring
 *      thread is how a paid relationship walks off the platform, and more
 *      importantly how a minor ends up in an unmonitored DM.
 *   4. **What a report must say.** The reasons a message can be reported for,
 *      and the rule that "other" needs words. Here rather than beside the write
 *      because the report dialog needs the same list the server checks, and a
 *      second copy in the component is how the two would come to disagree.
 *
 * ## Why this is not in src/lib/threads/
 *
 * It is the student *posture* over the same rules. The shared rules —
 * participation, closed threads, observers, broadcasts — are imported from
 * `@/lib/threads/types` and never restated here. A second copy of "may this
 * person read this thread" is how two answers to that question start to
 * disagree, and only one of them would be the one that is tested.
 *
 * ## No clock
 *
 * Nothing here depends on the time, so nothing here takes a `now`. The SLA
 * clock on a support thread already exists as `unansweredMinutes(thread, now)`
 * in `@/lib/threads/types`; a second one that read `Date.now()` itself would
 * be the untestable copy.
 */

import {
  SEND_REFUSAL_MESSAGES,
  SLA_DUE_MINUTES,
  participantFor,
  sendRefusal,
  type ParticipantLike,
  type SendRefusal,
  type ThreadLike,
} from "@/lib/threads/types";

/* ------------------------------------------------------------------ viewer */

/**
 * The three non-staff seats in `ThreadParticipant.role`.
 *
 * Staff are deliberately absent. A staff viewer carries capabilities and is
 * answered by `canRead`/`canSend` in `@/lib/threads/types`, which is also the
 * call path that writes the `AccessLog` row. Letting a staff viewer through the
 * student module would be a privileged read with no audit trail behind it.
 */
export const STUDENT_VIEWER_ROLES = ["student", "tutor", "parent"] as const;
export type StudentViewerRole = (typeof STUDENT_VIEWER_ROLES)[number];

export function isStudentViewerRole(value: unknown): value is StudentViewerRole {
  return typeof value === "string" && (STUDENT_VIEWER_ROLES as readonly string[]).includes(value);
}

export type StudentViewer = {
  userId: string;

  /**
   * Deliberately `string`, not `StudentViewerRole`.
   *
   * This is the trust boundary: the role arrives from a session, and a session
   * can carry a role this build has never heard of — an old cookie, a renamed
   * role, a staff role, a typo. Typing it as the union would make the compiler
   * assert a fact about untrusted input, and the runtime check below would read
   * as dead code somebody later deletes. Unknown means nothing is visible,
   * never everything.
   */
  role: string;

  /**
   * The thread ids the student has explicitly permitted this parent to read.
   *
   * Absent or empty means a parent sees nothing, which is the correct default:
   * a parent pays and worries (gap G2) but a fifteen-year-old's conversation
   * with their tutor is not automatically the parent's to read. The caller
   * derives this set from real rows — never from "is a parent", which is how
   * every thread would quietly become readable.
   *
   * Ignored for a student or tutor seat.
   */
  permittedThreadIds?: ReadonlySet<string>;
};

/**
 * A thread with its participants attached.
 *
 * `visibleThreads` takes one argument for the thread because the seats are
 * part of the question — a thread without its participants cannot be
 * authorised at all, and making the caller pass them separately invites the
 * call site that forgets and passes `[]`.
 */
export type StudentThread = ThreadLike & {
  id: string;
  participants: readonly ParticipantLike[];
};

/** `supportThreadFor` additionally needs `createdAt` to break a tie. */
export type SupportThread = StudentThread & { createdAt: Date };

/* ----------------------------------------------------------------- reading */

/**
 * The seat this viewer actually holds, or null.
 *
 * The *seat* decides what the viewer is, not the claimed `role`. A parent whose
 * session says `role: "student"` must still be judged by the parent rule —
 * otherwise the permission gate below is bypassed by editing one string.
 */
function seatFor(thread: StudentThread, viewer: StudentViewer): ParticipantLike | null {
  const seat = participantFor(thread.participants, { kind: "user", userId: viewer.userId });
  if (!seat) return null;

  // An invisible seat is an operations observer. This module renders the side
  // of the product the student can see, so an invisible participant has no
  // business here whatever role string their row carries.
  if (seat.invisible) return null;

  if (!isStudentViewerRole(seat.role)) return null;
  return seat;
}

function parentIsPermitted(thread: StudentThread, viewer: StudentViewer): boolean {
  return viewer.permittedThreadIds?.has(thread.id) === true;
}

function mayRead(thread: StudentThread, viewer: StudentViewer): boolean {
  // `Thread.status` says closed "hides the thread from the user", so this is
  // the schema's rule and not a presentation choice. Operations still see it
  // through the admin side.
  if (thread.status === "closed") return false;

  const seat = seatFor(thread, viewer);
  if (!seat) return false;

  if (seat.role === "parent") return parentIsPermitted(thread, viewer);
  return true;
}

/**
 * The threads this viewer may see, in the order they were given.
 *
 * Deny by default, in this order: an unrecognised role sees nothing, a missing
 * user id sees nothing, a non-participant sees nothing, a parent without an
 * explicit permission sees nothing. Only then does a seat grant access.
 *
 * Input order is preserved rather than re-sorted — the caller's query already
 * orders by `lastMessageAt`, and sorting again here would mean two different
 * inbox orders depending on which function ran last.
 */
export function visibleThreads<T extends StudentThread>(
  threads: readonly T[],
  viewer: StudentViewer,
): T[] {
  if (!isStudentViewerRole(viewer.role)) return [];

  // An empty user id would match a participant row with an empty `userId` —
  // which a bad backfill can produce — and hand a signed-out viewer a thread.
  if (!viewer.userId) return [];

  return threads.filter((thread) => mayRead(thread, viewer));
}

/* ----------------------------------------------------------------- posting */

export type StudentPostRefusal = SendRefusal | "unknown-viewer" | "not-permitted";

/**
 * Why this viewer may not post, or null if they may.
 *
 * Participation is checked BEFORE the thread's status. `sendRefusal` answers
 * "thread-closed" first, which is right for the admin inbox and wrong here: it
 * would confirm to a stranger holding a guessed thread id that the thread
 * exists. A stranger gets one answer — "not-a-participant" — whatever state the
 * thread is in.
 *
 * `leftAt` is read from the row directly rather than through `seatFor`, which
 * drops departed seats: "you left this conversation" is something the student
 * can understand, and "you are not part of this conversation" about a thread
 * sitting in their own history is not.
 *
 * This runs on the POST path, where the thread id comes from the request body
 * and never passed through `visibleThreads` — so every rule there is enforced
 * again here rather than assumed.
 */
export function postRefusal(
  thread: StudentThread,
  viewer: StudentViewer,
): StudentPostRefusal | null {
  if (!isStudentViewerRole(viewer.role) || !viewer.userId) return "unknown-viewer";

  const row = thread.participants.find((p) => p.userId === viewer.userId) ?? null;
  if (!row) return "not-a-participant";
  if (row.leftAt) return "left-thread";

  // An invisible seat, or a seat this module does not recognise (staff,
  // observer), may not post through the student route. Posting as somebody
  // absent from the participant list the student is shown is indefensible.
  if (row.invisible || !isStudentViewerRole(row.role)) return "observer-cannot-send";

  if (row.role === "parent" && !parentIsPermitted(thread, viewer)) return "not-permitted";

  // Closed, broadcast and observer rules are the shared ones. Restating them
  // here is how the two sides of the product start disagreeing about whether a
  // closed thread can be replied to.
  return sendRefusal(thread, thread.participants, { kind: "user", userId: viewer.userId });
}

/**
 * The refusal in the student's words (§8). A box that greys out with no reason
 * generates a support ticket every single time.
 */
export const STUDENT_POST_REFUSAL_MESSAGES: Record<StudentPostRefusal, string> = {
  ...SEND_REFUSAL_MESSAGES,
  "unknown-viewer": "Sign in to send a message.",
  "not-permitted": "Your child has not shared this conversation with you.",
};

/* ----------------------------------------------------------------- support */

export const SUPPORT_SUBJECT = "IBGram support";

/**
 * The response window the support thread promises the student, in hours.
 *
 * Derived from the inbox's own SLA constant instead of being typed into the
 * page, so the promise on screen and the badge operations work to cannot drift
 * apart. A product that says "within 24 hours" while ops chase a four-hour
 * target is two teams measuring different things.
 */
export const SUPPORT_RESPONSE_WINDOW_HOURS = SLA_DUE_MINUTES / 60;

/**
 * This student's one thread with the IBGram team, or null if it does not exist
 * yet and the caller should create it.
 *
 * Lazily, on purpose: a support thread per student created up front is a table
 * of empty threads and an inbox nobody can sort. The row appears when the
 * student first writes.
 *
 * A closed support thread does not count. `Thread.status` says closed blocks
 * new messages, so reopening one is operations' deliberate act with an audit
 * row behind it — not something a student reopens by typing. The student gets a
 * fresh thread, and last month's resolved one stays resolved.
 *
 * Two active threads should not exist, but a double submit can make them.
 * Earliest `createdAt` wins so that two tabs, or a page and the digest mailer,
 * land on the same thread instead of splitting the conversation in half.
 */
export function supportThreadFor<T extends SupportThread>(
  studentId: string,
  threads: readonly T[],
): T | null {
  if (!studentId) return null;

  const mine = threads.filter(
    (thread) =>
      thread.kind === "support" &&
      thread.status === "active" &&
      // An unparseable date is dropped rather than sorted to one end: NaN
      // compares false in both directions, so one bad row leaves the whole sort
      // order undefined and the tie-break meaningless.
      Number.isFinite(thread.createdAt?.getTime?.()) &&
      thread.participants.some(
        (p) => p.userId === studentId && p.role === "student" && !p.leftAt && !p.invisible,
      ),
  );

  return [...mine].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
}

export type SupportThreadDraft = {
  kind: "support";
  subject: string;
  status: "active";
  participants: ReadonlyArray<{ userId: string; role: "student" }>;
};

/**
 * What to create when `supportThreadFor` returned null.
 *
 * It exists so the "one support thread per student" invariant — kind `support`,
 * active, the student seated as `student` — is in the same tested file as the
 * lookup that relies on it. Built inline in a route handler, the two drift and
 * the lookup stops finding what the route wrote.
 *
 * Operations are NOT seated here. A support thread with no staff seat is
 * exactly what the inbox's "`firstStaffReplyAt` is null" query exists to find;
 * pre-seating whoever is on shift would mark it answered before anyone read it.
 */
export function supportThreadDraft(studentId: string): SupportThreadDraft {
  return {
    kind: "support",
    subject: SUPPORT_SUBJECT,
    status: "active",
    participants: [{ userId: studentId, role: "student" }],
  };
}

/* ------------------------------------------------------------------ safety */

export type ContactKind = "email" | "phone";

/** One flagged span. `text` is always `input.slice(start, end)`. */
export type ContactFlag = {
  kind: ContactKind;
  /** Inclusive index of the first character. */
  start: number;
  /** Exclusive index of the last character, so `end - start` is the length. */
  end: number;
  text: string;
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * A digit, then any run of digits and separators ending in a digit.
 *
 * Letters are not separators, so "I scored 7 in HL Maths" cannot join its two
 * numbers into one candidate. The match is greedy and starts at the first
 * digit, which is what makes a twenty-digit run produce one over-long candidate
 * that is then rejected whole — rather than a fifteen-digit prefix flagged as a
 * phone number, which would point the reviewer at the wrong characters.
 */
const PHONE_CANDIDATE = /\+?\d(?:[\d\s().-]*\d)?/g;

const PHONE_MIN_DIGITS = 10;
/** E.164: fifteen digits is the longest number that can exist. */
const PHONE_MAX_DIGITS = 15;

function digitGroups(candidate: string): string[] {
  return candidate.split(/\D+/).filter(Boolean);
}

/**
 * Three or more groups of exactly four digits, with no country code.
 *
 * "Paper 1 2024 2025 2026" is an ordinary sentence in an IB tutoring thread and
 * it is thirteen digits separated by spaces. A flagger that trips on exam
 * sessions every day is a flagger operations learn to dismiss, and then the one
 * real number goes past with the rest.
 *
 * Counted rather than required of every group, because the run that starts a
 * candidate is usually something else entirely — the "1" of "Paper 1" — and an
 * `every` test is defeated by it.
 *
 * ponytail: a heuristic, not a parser. It cannot tell "9876 5432 1098" from
 * three years, so it lets that spelling of a number through. If that spelling
 * shows up in real reports, parse with libphonenumber rather than widening
 * this.
 */
function looksLikeNumberList(candidate: string): boolean {
  // A country code means somebody typed a phone number, not a list of years.
  if (candidate.startsWith("+")) return false;
  return digitGroups(candidate).filter((group) => group.length === 4).length >= 3;
}

function overlaps(a: ContactFlag, b: ContactFlag): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Flag every phone number and email address in a message. Never rewrite one.
 *
 * ## Why flagging, and not redacting
 *
 * 1. **A rewritten message destroys the evidence.** If a tutor and a student
 *    did swap numbers and take the relationship off the platform, the exact
 *    text is the only thing operations can act on. Replacing it with
 *    "[hidden]" leaves a safety case with nothing in it.
 * 2. **False positives are certain.** An order id, a price, an ISBN and a
 *    physics constant are all long digit runs. Silently mangling a tutor's
 *    worked solution teaches both sides that the product corrupts their
 *    messages: the cost of a wrong flag is a human glancing at it, while the
 *    cost of a wrong rewrite is a lesson that no longer makes sense.
 * 3. **Both sides have to see what tripped.** A student told "your message was
 *    changed", with no span to point at, cannot tell a safety rule from a bug.
 *
 * Spans never overlap and come back sorted by `start`, so a renderer can walk
 * them once to wrap each one.
 *
 * Ceilings this does not reach: a number spelled in words ("nine eight seven")
 * and "name at gmail dot com" both pass. Each needs its own rule, and neither
 * is worth a bad parser now.
 */
export function redactContact(text: string): ContactFlag[] {
  // Guards the runtime, not the types: a message body arrives as JSON, and
  // `null` here would throw inside `matchAll` on a page that merely rendered a
  // thread.
  if (!text || typeof text !== "string") return [];

  const flags: ContactFlag[] = [];

  // Emails first, so a phone-shaped local part ("9876543210@gmail.com") is
  // reported once, as the email it is, rather than twice.
  for (const match of text.matchAll(EMAIL)) {
    if (match.index === undefined) continue;
    flags.push({
      kind: "email",
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
    });
  }

  for (const match of text.matchAll(PHONE_CANDIDATE)) {
    if (match.index === undefined) continue;
    const candidate = match[0];

    const digits = digitGroups(candidate).join("").length;
    if (digits < PHONE_MIN_DIGITS || digits > PHONE_MAX_DIGITS) continue;
    if (looksLikeNumberList(candidate)) continue;

    const flag: ContactFlag = {
      kind: "phone",
      start: match.index,
      end: match.index + candidate.length,
      text: candidate,
    };
    if (flags.some((existing) => overlaps(existing, flag))) continue;
    flags.push(flag);
  }

  return flags.sort((a, b) => a.start - b.start);
}

/**
 * Should this thread's messages be screened for contact details?
 *
 * Only a tutoring thread. In a support thread the student is *supposed* to give
 * operations a number to call back on, and flagging that would fill the safety
 * queue with the one case that is always fine. Team and broadcast threads are
 * staff-to-staff.
 */
export function screensContact(thread: ThreadLike): boolean {
  return thread.kind === "tutoring";
}

/* --------------------------------------------------------------- reporting */

/**
 * `MessageReport.reason`, in the order the report dialog offers them.
 *
 * The same five the CHECK in `002-safety-payer-contact-window.sql` accepts.
 * Checked here first because a value outside the list fails that CHECK with a
 * raw Postgres error, and somebody reporting harassment is owed a sentence,
 * not a stack trace.
 */
export const REPORT_REASONS = ["harassment", "inappropriate", "contact-sharing", "spam", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  harassment: "Harassment or bullying",
  inappropriate: "Inappropriate or sexual content",
  // The contact flagger above sees the number. This is the person saying it
  // was not an accident.
  "contact-sharing": "Asking to move off IBGram or swap contact details",
  spam: "Spam or advertising",
  other: "Something else",
};

/** Room to explain; not room for a second transcript. */
export const REPORT_NOTE_MAX = 1000;

export type ReportDraft =
  | { ok: true; reason: ReportReason; note: string | null }
  | { ok: false; error: string };

/**
 * A report as it may be written, or the reason it may not.
 *
 * "Other" needs a note: the CHECK refuses it bare, and "something else" with
 * nothing beside it is a report operations cannot act on. A blank note on any
 * other reason is stored as null rather than "", so "did they explain" has one
 * spelling in the queue.
 */
// `reason` is optional in the TYPE because a form body may simply not carry it;
// the check below refuses that case at runtime, which is where it belongs.
export function parseReport(input: { reason?: unknown; note?: unknown }): ReportDraft {
  const reason = input.reason;
  if (typeof reason !== "string" || !(REPORT_REASONS as readonly string[]).includes(reason)) {
    return { ok: false, error: "Choose what is wrong with this message." };
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (reason === "other" && !note) {
    return { ok: false, error: "Say what is wrong — “something else” needs a few words before we can act on it." };
  }
  if (note.length > REPORT_NOTE_MAX) {
    return { ok: false, error: `Keep the note under ${REPORT_NOTE_MAX} characters.` };
  }
  return { ok: true, reason: reason as ReportReason, note: note || null };
}

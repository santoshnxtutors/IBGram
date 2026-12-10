/**
 * The privacy surface: what a download contains, what a deletion does, and
 * which consents are on record.
 *
 * studentplan.md §S6 ("Privacy") closes gap G10 — "No privacy surface. No data
 * download, no consent record. DPDP exposure."
 *
 * Everything here is a declaration rather than a doer. `dataExportManifest`
 * does not build an archive and `deletionPlan` does not delete anything: they
 * return the list the page shows and the job then works from. That split is
 * the point. A student reads these lists before they decide, so the list and
 * the job have to be the same object — a page that promises one set of files
 * and a worker that writes another is how a data-protection complaint starts.
 *
 * Two rules shape the whole file:
 *
 *   1. **Never state something the schema cannot deliver.** Every model named
 *      below exists in `database/prisma/schema.prisma`, and each disposition
 *      follows that model's real `onDelete`. Where a promise and the schema
 *      disagree today, the comment says so instead of the text quietly
 *      becoming false.
 *   2. **Unknown is not zero.** An uncounted section still goes into the
 *      archive; only a section counted at exactly zero is shown as empty.
 *      "Nothing recorded yet" printed over data we simply did not count reads
 *      as "you lost my records".
 *
 * No date is formatted here. Every time is epoch milliseconds and the view
 * renders it in the viewer's own zone — an overseas family must not be handed
 * an IST-shaped deletion deadline.
 */

import { toEpoch, type Timestamp } from "@/lib/student/family";

// ---------------------------------------------------------------------------
// Download my data
// ---------------------------------------------------------------------------

export const EXPORT_SECTIONS = [
  "profile",
  "classes",
  "attendance",
  "progress",
  "money",
  "messages",
  "family",
  "consents",
  "notifications",
  "signins",
  "access-log",
  "reviews",
  "resources",
] as const;
export type ExportSectionKey = (typeof EXPORT_SECTIONS)[number];

export type ExportSection = {
  key: ExportSectionKey;
  /** In the student's words, per §8: "Your classes", not "Session entities". */
  label: string;
  /** The path inside the archive. Named here so the page and the worker cannot
   *  drift about what the zip looks like. */
  file: string;
  /** The Prisma models the section is built from. Listed so a reviewer can
   *  check nothing was left out, and so the loader has one place to read. */
  models: readonly string[];
  /** Rows the loader counted, or `null` when it did not count. `null` is not
   *  zero — see rule 2 at the top of this file. */
  count: number | null;
  /** `false` only when we know there is nothing: a count of exactly zero. */
  included: boolean;
};

/** Something deliberately left out of the download, and why. Disclosed rather
 *  than omitted: a download with silent gaps is the thing DPDP punishes. */
export type ExportExclusion = {
  key: string;
  label: string;
  reason: string;
};

export type StudentExportInput = {
  studentId: string;
  /** Per-section row counts. A key that is absent means "not counted", which
   *  the manifest treats as "include it", never as "it is empty". */
  counts?: Readonly<Partial<Record<ExportSectionKey, number>>> | null;
};

export type DataExportManifest = {
  studentId: string;
  generatedAt: number;
  sections: readonly ExportSection[];
  excluded: readonly ExportExclusion[];
};

type SectionSpec = Pick<ExportSection, "key" | "label" | "file" | "models">;

const SECTION_SPECS: readonly SectionSpec[] = [
  {
    key: "profile",
    label: "Your account and profile",
    file: "profile.json",
    models: ["User", "StudentProfile"],
  },
  {
    key: "classes",
    label: "Your classes and demos",
    file: "classes.json",
    models: ["TeachingSession", "DemoBooking", "DemoRequest", "TeachingHoliday"],
  },
  {
    key: "attendance",
    label: "Who turned up, class by class",
    file: "attendance.json",
    models: ["Attendance"],
  },
  {
    key: "progress",
    label: "What was covered and what was set",
    file: "progress.json",
    // Only the shared half. `LessonNote` keeps the tutor's private assessment
    // in a separate column precisely so one can be handed over without the
    // other; see the exclusion below.
    models: ["LessonNote (shared fields only)"],
  },
  {
    key: "money",
    label: "What was paid and what was bought",
    file: "money.json",
    models: ["Payment", "Invoice", "TuitionPackage", "Refund"],
  },
  {
    key: "messages",
    label: "Your messages",
    file: "messages.json",
    models: ["Conversation", "Thread", "ThreadParticipant", "Message"],
  },
  {
    key: "family",
    label: "Your family links",
    file: "family.json",
    models: ["Family", "FamilyMember"],
  },
  {
    key: "consents",
    label: "What you agreed to, and when",
    file: "consents.json",
    models: ["ConsentRecord"],
  },
  {
    key: "notifications",
    label: "Alerts we sent you, and your settings",
    file: "notifications.json",
    models: ["Notification", "NotificationPreference", "OutboundMessage"],
  },
  {
    key: "signins",
    label: "Sign-ins and devices",
    file: "signins.json",
    models: ["Session", "LoginAttempt"],
  },
  {
    key: "access-log",
    label: "Who at IBGram opened your record",
    file: "access-log.json",
    models: ["AccessLog", "RevealLog", "ExportLog"],
  },
  {
    key: "reviews",
    label: "Reviews you wrote",
    file: "reviews.json",
    models: ["TutorReview", "ReviewRequest"],
  },
  {
    key: "resources",
    label: "Files and resources shared with you",
    file: "resources.json",
    models: ["ResourceLink", "TutorResource", "Asset"],
  },
];

const EXPORT_EXCLUSIONS: readonly ExportExclusion[] = [
  {
    key: "tutor-private-notes",
    label: "A tutor's private assessment of a lesson",
    reason:
      "Written in confidence for our teaching staff and kept in a separate field from the lesson summary you can see. Ask support and we will review the request.",
  },
  {
    key: "other-people-messages",
    label: "Messages other people wrote in a shared thread",
    reason:
      "They are somebody else's words. Your own messages are in the download in full, with the dates and the thread they belong to.",
  },
  {
    key: "internal-staff-records",
    label: "Internal staff notes and the audit trail",
    reason:
      "Our record of how we handled your account, including who opened it. Not in the automatic download, available on request.",
  },
  {
    key: "card-details",
    label: "Card and bank details",
    reason:
      "We never hold them. Payments go straight to our payment provider, and we only keep the amount, the date and the reference.",
  },
];

/**
 * What a data download contains. Pure, so the page and the archive worker read
 * the same list, and so the list can be reviewed without running an export.
 */
export function dataExportManifest(student: StudentExportInput, now: Timestamp): DataExportManifest {
  const generatedAt = toEpoch(now) ?? 0;
  const counts = student?.counts ?? null;

  const sections = SECTION_SPECS.map((spec): ExportSection => {
    const raw = counts ? counts[spec.key] : undefined;
    // Only a real, finite zero means empty. `undefined` means uncounted and
    // `NaN` means a broken count; both have to stay in the archive, because
    // the alternative is dropping a section that has data in it.
    const count = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    return { ...spec, count, included: count === null || count > 0 };
  });

  return { studentId: student?.studentId ?? "", generatedAt, sections, excluded: EXPORT_EXCLUSIONS };
}

// ---------------------------------------------------------------------------
// Delete my account
// ---------------------------------------------------------------------------

/** §S6: "delete my account with a 30-day window". The window is the student's
 *  chance to change their mind, and it is also ours to stop a hijacked account
 *  erasing somebody's history. */
export const DELETION_WINDOW_DAYS = 30;

/**
 * - `erased` — the rows go.
 * - `anonymised` — the row survives with the link to you cut. Every one of
 *   these maps to an `onDelete: SetNull` in the schema, so this is a statement
 *   about what the database will actually do.
 * - `retained` — kept in full, including the name it was issued to.
 */
export type DeletionDisposition = "erased" | "anonymised" | "retained";

/**
 * A discriminated union rather than an optional `reason`, so TypeScript itself
 * refuses an item that is kept without saying why. The reason is the sentence
 * the student reads, which is why it names the cause rather than saying
 * "for business purposes".
 */
export type DeletionItem =
  | { key: string; label: string; disposition: "erased"; models: readonly string[] }
  | {
      key: string;
      label: string;
      disposition: "anonymised" | "retained";
      models: readonly string[];
      reason: string;
    };

export type DeletionPlan = {
  studentId: string;
  requestedAt: number;
  /** When the erase runs. Epoch ms; the view formats it in the viewer's zone. */
  erasesAt: number;
  windowDays: number;
  /** Same instant as `erasesAt`: signing in before then cancels the request.
   *  Named separately because it is a different promise, and a future change to
   *  one of them should not silently move the other. */
  cancellableUntil: number;
  items: readonly DeletionItem[];
};

const DELETION_ITEMS: readonly DeletionItem[] = [
  {
    key: "account",
    label: "Your login, profile, photo and preferences",
    disposition: "erased",
    models: ["User", "StudentProfile", "NotificationPreference"],
  },
  {
    key: "sessions",
    label: "Every signed-in device",
    disposition: "erased",
    models: ["Session", "RefreshToken", "PasswordResetToken"],
  },
  {
    key: "messages",
    label: "Your messages with tutors and support",
    disposition: "erased",
    models: ["Conversation", "Message", "ThreadParticipant"],
  },
  {
    key: "notifications",
    label: "Alerts and reminders",
    disposition: "erased",
    models: ["Notification"],
  },
  {
    key: "attendance",
    label: "Your attendance marks",
    disposition: "erased",
    models: ["Attendance"],
  },
  {
    key: "resources",
    label: "Files and homework shared with you",
    disposition: "erased",
    models: ["ResourceLink"],
  },
  {
    key: "classes",
    label: "The classes themselves",
    disposition: "anonymised",
    models: ["TeachingSession"],
    reason:
      "The class happened and the tutor was paid for it, so the lesson stays on the timetable with your name taken off.",
  },
  {
    key: "progress",
    label: "Lesson summaries and homework set",
    disposition: "anonymised",
    models: ["LessonNote"],
    reason:
      "A lesson note belongs to the tutor's record of the class. It stays attached to the class, which no longer names you.",
  },
  {
    key: "money",
    label: "Payments, invoices and packages",
    disposition: "retained",
    models: ["Payment", "Invoice", "TuitionPackage", "Refund", "LedgerEntry"],
    // The honest part. SetNull drops `Payment.studentId`, but the denormalised
    // `customerName` / `customerEmail` / `customerPhone` columns on the same
    // row are not touched, and an invoice has to carry the name it was issued
    // to in order to be an invoice at all. Saying "anonymised" here would be
    // the one untrue line on the page.
    reason:
      "Accounting records have to be kept for tax, and an invoice carries the name it was issued to. These are not deleted, and they are not used to contact you again.",
  },
  {
    key: "consents",
    label: "What you agreed to, and when you withdrew it",
    disposition: "retained",
    models: ["ConsentRecord"],
    // Schema blocker, deliberately recorded here rather than left to be
    // discovered: `ConsentRecord.user` is `onDelete: Cascade`, so a hard delete
    // destroys these rows and this promise with them. `userId` is already
    // nullable, so the fix is one relation attribute -- SetNull -- and until
    // that lands this line is a product promise the database does not keep.
    reason:
      "We have to be able to show what you were asked and what you answered. Deleting it would remove the proof that protects you.",
  },
  {
    key: "reviews",
    label: "Reviews you wrote about a tutor",
    disposition: "anonymised",
    models: ["TutorReview", "ReviewRequest"],
    reason:
      "Other families read them when choosing a tutor, so the review stays published with your account unlinked from it.",
  },
  {
    key: "audit",
    label: "Our security log of actions on your account",
    disposition: "anonymised",
    models: ["AuditLog"],
    reason:
      "A record of who changed what has to survive a deletion, or it could not be used to investigate one. Your id is removed from it.",
  },
];

/**
 * What a deletion erases, what it keeps, and why — item by item, because the
 * list is what the student is shown before they confirm.
 *
 * The item list is fixed rather than derived from the account's data: a student
 * with no payments still needs to read that payments would be kept, since that
 * is the fact that might change their mind.
 */
export function deletionPlan(student: { studentId: string }, now: Timestamp): DeletionPlan {
  const requestedAt = toEpoch(now) ?? 0;
  const erasesAt = requestedAt + DELETION_WINDOW_DAYS * 24 * 60 * 60_000;
  return {
    studentId: student?.studentId ?? "",
    requestedAt,
    erasesAt,
    windowDays: DELETION_WINDOW_DAYS,
    cancellableUntil: erasesAt,
    items: DELETION_ITEMS,
  };
}

// ---------------------------------------------------------------------------
// Consents
// ---------------------------------------------------------------------------

/** Exactly the four values `ConsentRecord.kind` documents. A row with any
 *  other kind is surfaced, not silently honoured. */
export const CONSENT_KINDS = ["data-processing", "parent-for-minor", "recording", "marketing"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/** `ConsentRecord` as the loader reads it. Already scoped to this student by
 *  the loader's `where`; this function does no filtering by owner, so a caller
 *  must never hand it another account's rows. */
export type ConsentRecordRow = {
  kind: string;
  granted: boolean;
  statement: string;
  createdAt: Timestamp;
  revokedAt?: Timestamp | null;
  /** `ConsentRecord.grantedByUserId`. A reader that does not select it gets no
   *  parental grant at all — see `countsAsRecord`. */
  grantedByUserId?: string | null;
};

/**
 * Is this row evidence of anything?
 *
 * A `parent-for-minor` GRANT counts only when a parent (from their own linked
 * account) or staff put it on record — `grantedByUserId`. A student ticking a
 * box on their own account, or typing a guardian's email on the demo sheet, is
 * the student's claim, not a parent's agreement; those rows stay on record but
 * never satisfy a gate or read as "agreed". Refusals and withdrawals always
 * count: a no is a no whoever wrote it down. So such a grant that staff have
 * withdrawn counts once the withdrawal is in force at `at`, and reads as
 * "withdrawn" — not before, or it would read as a live grant.
 */
export function countsAsRecord(row: ConsentRecordRow, kind: ConsentKind, at: number): boolean {
  if (kind !== "parent-for-minor" || !row.granted) return true;
  if (typeof row.grantedByUserId === "string" && row.grantedByUserId.trim() !== "") return true;
  if (row.revokedAt === null || row.revokedAt === undefined) return false;
  // Unreadable counts as in force, as it does in `consentState`.
  const revokedAt = toEpoch(row.revokedAt);
  return revokedAt === null || revokedAt <= at;
}

export type ConsentStatus = {
  kind: ConsentKind;
  state: "granted" | "withdrawn" | "refused" | "missing";
  /** The exact wording that was on screen at the time, never re-worded from
   *  today's copy — consent to text nobody kept is not consent you can
   *  demonstrate later, which is why the column exists. */
  statement: string | null;
  grantedAt: number | null;
  withdrawnAt: number | null;
};

export type ConsentState = {
  consents: readonly ConsentStatus[];
  /** Kinds with nothing usable on record. What the privacy page asks for. */
  missing: readonly ConsentKind[];
  /** Kinds we stored and no longer recognise. Surfaced rather than dropped: a
   *  consent the code has forgotten about is something a person should see. */
  unrecognised: readonly string[];
};

/**
 * Current consents, with the timestamps, and which are missing.
 *
 * Three decisions worth knowing about, each one chosen so that an odd row
 * cannot manufacture a consent:
 *
 *   - **The latest record per kind wins**, and on an exact `createdAt` tie the
 *     *denying* one wins. Two rows written in the same millisecond is a
 *     double-submit, and when we cannot tell which came last the safe answer
 *     is the one that grants less.
 *   - **A record dated in the future is ignored.** It has not happened yet, so
 *     it cannot be relied on; clock skew must not grant anything.
 *   - **`revokedAt === now` is withdrawn**, and a `revokedAt` in the future is
 *     a scheduled withdrawal that has not taken effect, so the consent still
 *     reads as granted until then.
 *
 * A row whose `createdAt` cannot be read is dropped. If it was the only row for
 * its kind, that kind comes back `missing`, and the page asks again — which is
 * the right outcome, because an unreadable record is not evidence of anything.
 */
export function consentState(records: readonly ConsentRecordRow[] | null | undefined, now: Timestamp): ConsentState {
  const at = toEpoch(now);
  // An unreadable clock cannot establish that a consent is current, and it
  // cannot establish that a withdrawal has taken effect either. Reporting
  // everything as missing asks again, which is the harmless direction.
  if (at === null) {
    return {
      consents: CONSENT_KINDS.map((kind) => ({
        kind,
        state: "missing" as const,
        statement: null,
        grantedAt: null,
        withdrawnAt: null,
      })),
      missing: CONSENT_KINDS,
      unrecognised: [],
    };
  }

  const unrecognised = new Set<string>();
  const latest = new Map<ConsentKind, { row: ConsentRecordRow; createdAt: number }>();

  for (const row of records ?? []) {
    if (!row || typeof row.kind !== "string") continue;
    const kind = row.kind.trim().toLowerCase();
    if (!(CONSENT_KINDS as readonly string[]).includes(kind)) {
      if (kind) unrecognised.add(row.kind);
      continue;
    }
    const createdAt = toEpoch(row.createdAt);
    if (createdAt === null) continue;
    if (createdAt > at) continue;

    const key = kind as ConsentKind;
    if (!countsAsRecord(row, key, at)) continue;
    const held = latest.get(key);
    if (!held || createdAt > held.createdAt) {
      latest.set(key, { row, createdAt });
      continue;
    }
    // Equal timestamps: keep whichever grants less, so a double-submit cannot
    // be resolved in the permissive direction by input order.
    if (createdAt === held.createdAt && grantsLess(row, held.row)) latest.set(key, { row, createdAt });
  }

  const consents: ConsentStatus[] = CONSENT_KINDS.map((kind) => {
    const held = latest.get(kind);
    if (!held) return { kind, state: "missing", statement: null, grantedAt: null, withdrawnAt: null };
    const { row, createdAt } = held;
    const revokedAt = row.revokedAt === null || row.revokedAt === undefined ? null : toEpoch(row.revokedAt);
    const statement = typeof row.statement === "string" && row.statement.trim() ? row.statement : null;

    if (!row.granted) {
      return { kind, state: "refused", statement, grantedAt: null, withdrawnAt: null };
    }
    // An unreadable revokedAt is treated as a withdrawal in force: we know
    // somebody set it, and the safe reading of "we cannot tell when" is "no
    // longer granted".
    if (row.revokedAt !== null && row.revokedAt !== undefined && (revokedAt === null || revokedAt <= at)) {
      return { kind, state: "withdrawn", statement, grantedAt: createdAt, withdrawnAt: revokedAt };
    }
    return { kind, state: "granted", statement, grantedAt: createdAt, withdrawnAt: null };
  });

  return {
    consents,
    missing: consents.filter((c) => c.state === "missing").map((c) => c.kind),
    unrecognised: [...unrecognised],
  };
}

/** Does `candidate` grant less than `incumbent`? Used only to break an exact
 *  timestamp tie. A refusal beats a grant, and a revoked grant beats a live
 *  one. */
function grantsLess(candidate: ConsentRecordRow, incumbent: ConsentRecordRow): boolean {
  const rank = (row: ConsentRecordRow): number =>
    !row.granted ? 0 : row.revokedAt !== null && row.revokedAt !== undefined ? 1 : 2;
  return rank(candidate) < rank(incumbent);
}

export type MinorConsentGate =
  | { ok: true; basis: "adult" | "consent-on-record" }
  | { ok: false; reason: "age-unknown" | "consent-missing" | "consent-withdrawn" | "consent-refused" };

/**
 * May this booking complete? §S6: "under-18 accounts require a recorded
 * consent before a booking completes."
 *
 * `isMinor` stays an argument, and `null` stays a real answer. `isMinorAt`
 * below computes it from `StudentProfile.dateOfBirth`, but that column is
 * optional and most accounts predate it, so "we do not know" is the common
 * case rather than an edge one. An age is never derived from `grade`: that
 * would put a legal decision on a guess.
 *
 * `age-unknown` is kept distinct from `consent-missing` because they send the
 * caller somewhere different — one is "ask for the date of birth", the other is
 * "ask the parent" — and `minorConsentOutcome` turns each of the four into the
 * sentence that asks for the right thing.
 */
export function minorConsentGate(
  subject: { isMinor: boolean | null },
  records: readonly ConsentRecordRow[] | null | undefined,
  now: Timestamp,
): MinorConsentGate {
  if (subject?.isMinor === false) return { ok: true, basis: "adult" };
  if (subject?.isMinor !== true) return { ok: false, reason: "age-unknown" };

  const parental = consentState(records, now).consents.find((c) => c.kind === "parent-for-minor");
  switch (parental?.state) {
    case "granted":
      return { ok: true, basis: "consent-on-record" };
    case "withdrawn":
      return { ok: false, reason: "consent-withdrawn" };
    case "refused":
      return { ok: false, reason: "consent-refused" };
    default:
      return { ok: false, reason: "consent-missing" };
  }
}

/** The age DPDP's child-data rules turn on, and the one §S6 names. */
export const MINOR_AGE_YEARS = 18;

/**
 * Is this account under 18 on `now`, or do we not know?
 *
 * `null` is "we do not know", and it is returned for an absent date, an
 * unreadable one, a date in the future and an age past 120. A typo must not be
 * able to manufacture an adult: every one of those cases sends
 * `minorConsentGate` to `age-unknown`, which asks again, instead of to the
 * `adult` pass.
 *
 * All arithmetic is in UTC. `StudentProfile.dateOfBirth` is `@db.Date`, which
 * Prisma hands back as UTC midnight of the stored day, so the UTC getters
 * recover exactly the calendar date somebody typed. Reading it with local
 * getters would shift that day by one west of Greenwich, and the day it would
 * shift is the one that decides whether a person is a minor.
 */
export function isMinorAt(dateOfBirth: Timestamp | null | undefined, now: Timestamp): boolean | null {
  const bornMs = toEpoch(dateOfBirth);
  const atMs = toEpoch(now);
  if (bornMs === null || atMs === null) return null;

  const born = new Date(bornMs);
  const at = new Date(atMs);
  const beforeBirthdayThisYear =
    at.getUTCMonth() < born.getUTCMonth() ||
    (at.getUTCMonth() === born.getUTCMonth() && at.getUTCDate() < born.getUTCDate());
  const years = at.getUTCFullYear() - born.getUTCFullYear() - (beforeBirthdayThisYear ? 1 : 0);

  if (years < 0 || years > 120) return null;
  return years < MINOR_AGE_YEARS;
}

/**
 * The exact wording a parent is shown when they agree on a minor's behalf, and
 * the exact wording written to `ConsentRecord.statement`.
 *
 * One constant, because the column exists so that the sentence somebody agreed
 * to can be produced later. A form that renders one sentence while the write
 * stores another is the failure the column was added to prevent, so both read
 * this.
 */
export const MINOR_CONSENT_STATEMENT =
  "I am the parent or legal guardian of this student, who is under 18. I agree to IBGram holding and using their records to arrange, teach and bill for their classes, and I give this agreement on their behalf.";

/** What the student (or the parent) has to do next. `null` when nothing is
 *  needed. */
export type MinorConsentAsk = "date-of-birth" | "parent-consent";

/**
 * A union and not a record with optional fields, so that a refusal cannot
 * exist without the sentence that explains it and the thing it asks for. The
 * `code` is what a caller branches on — never the message text, the same rule
 * this repo applies to Prisma errors and for the same reason: copy gets
 * rewritten by somebody who is not thinking about a branch.
 *
 * `ok` is `minorConsentGate`'s own verdict, unchanged. This function explains
 * a decision; it never softens one.
 */
export type MinorConsentOutcome =
  | { ok: true; code: "ADULT" | "CONSENT_ON_RECORD"; ask: null; message: null }
  | {
      ok: false;
      code: "AGE_UNKNOWN" | "CONSENT_MISSING" | "CONSENT_WITHDRAWN" | "CONSENT_REFUSED";
      ask: MinorConsentAsk;
      message: string;
    };

/**
 * The gate's verdict as something a caller can act on and a person can read.
 *
 * Four refusals, four different sentences, because they need four different
 * things done. Collapsing them into "consent required" is what makes a student
 * message support instead of filling in the one field that would clear it.
 */
export function minorConsentOutcome(gate: MinorConsentGate): MinorConsentOutcome {
  if (gate.ok) {
    return {
      ok: true,
      code: gate.basis === "adult" ? "ADULT" : "CONSENT_ON_RECORD",
      ask: null,
      message: null,
    };
  }

  switch (gate.reason) {
    case "age-unknown":
      return {
        ok: false,
        code: "AGE_UNKNOWN",
        ask: "date-of-birth",
        message:
          "We need the student's date of birth first. Add it on your profile — if you are 18 or over, nothing else is needed.",
      };
    case "consent-withdrawn":
      return {
        ok: false,
        code: "CONSENT_WITHDRAWN",
        ask: "parent-consent",
        message:
          "The parent or guardian agreement on this account was withdrawn, so an under-18 account cannot book. A linked parent can give it again from their own login — your account page asks them.",
      };
    case "consent-refused":
      return {
        ok: false,
        code: "CONSENT_REFUSED",
        ask: "parent-consent",
        message:
          "A parent or guardian said no to agreeing on this student's behalf, so an under-18 account cannot book. Talk to them, or message us if that answer was recorded by mistake.",
      };
    default:
      return {
        ok: false,
        code: "CONSENT_MISSING",
        ask: "parent-consent",
        message:
          "This account is under 18, so a parent or guardian has to agree on the student's behalf before a booking is confirmed. A linked parent gives it from their own login — your account page asks them.",
      };
  }
}

/**
 * Decision 4: staff reading tutoring chats is "allowed with the capability,
 * logged, and stated plainly on the privacy page. Silent surveillance is a
 * trust problem; disclosed quality review is not."
 *
 * Kept as a constant beside the rules rather than typed into a component, so
 * the sentence that discloses the practice cannot be edited away by somebody
 * tidying up a page.
 */
export const STAFF_REVIEW_NOTICE =
  "Our staff can open a conversation between you and a tutor when they are checking quality or looking into a complaint. Every time somebody does, it is recorded, and you can see that record in the “Who at IBGram opened your record” section of your data download.";

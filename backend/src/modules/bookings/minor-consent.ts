/**
 * studentplan.md §S6: "under-18 accounts require a recorded consent before a
 * booking completes."
 *
 * ## Why this file is a second implementation
 *
 * The canonical one is `minorConsentGate` / `minorConsentOutcome` in
 * `src/lib/student/privacy.ts`, with its own exhaustive test, and the Next
 * side calls it directly. This is a duplicate, and that is a constraint rather
 * than a choice: `backend/tsconfig.json` sets `rootDir: "src"` and declares no
 * `@/*` paths, so nothing under `backend/src` can import a module from the
 * Next app's `src` — tsc refuses to emit a file outside the root. The honest
 * fix is to lift the pure rule into `@ibgram/shared`, which both apps already
 * depend on; until then these two must be changed together, and the four
 * codes, the UTC age arithmetic, the counting rule and the tie-break below are
 * deliberately the same as the shared version's.
 *
 * ## Why it holds no database
 *
 * This is a security boundary, so the rules are the part that has to be
 * exercised exhaustively — and a rule that can only be run against a live
 * database is a rule nobody runs. The caller does the two reads and hands the
 * rows in. `bookings.service.ts` is the only caller.
 */

/** The age DPDP's child-data rules turn on, and the one §S6 names. */
export const MINOR_AGE_YEARS = 18;

/**
 * Under 18 on `now`, or `null` for "we do not know".
 *
 * `null` covers an absent date, an unreadable one, a date in the future and an
 * age past 120. None of those may come back as "adult": a typo must not be
 * able to clear this gate, and `null` sends the caller to `AGE_UNKNOWN`, which
 * asks again.
 *
 * UTC throughout. `StudentProfile.dateOfBirth` is `@db.Date`, which Prisma
 * hands back as UTC midnight of the stored day, so the UTC getters recover
 * exactly the calendar date somebody typed. Local getters would move that day
 * by one west of Greenwich, and that day is the one that decides whether a
 * person is a minor.
 */
export function isMinorAt(dateOfBirth: Date | null | undefined, now: Date): boolean | null {
  if (!dateOfBirth || Number.isNaN(dateOfBirth.getTime()) || Number.isNaN(now.getTime())) return null;
  const beforeBirthdayThisYear =
    now.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (now.getUTCMonth() === dateOfBirth.getUTCMonth() && now.getUTCDate() < dateOfBirth.getUTCDate());
  const years = now.getUTCFullYear() - dateOfBirth.getUTCFullYear() - (beforeBirthdayThisYear ? 1 : 0);
  if (years < 0 || years > 120) return null;
  return years < MINOR_AGE_YEARS;
}

/** A `ConsentRecord` row, already filtered to `kind: "parent-for-minor"` and to
 *  this student by the caller's `where`. Nothing here checks the owner, so a
 *  caller must never hand it another account's rows. */
export type ParentConsentRow = {
  granted: boolean;
  revokedAt: Date | null;
  createdAt: Date;
  /** Who put a grant on record: a linked parent's own account, or staff. Null
   *  for a student's own tick or a guardian-email request. Not optional: the
   *  rule cannot be applied without it, so a reader that does not select it
   *  must not compile. */
  grantedByUserId: string | null;
};

export type MinorConsentVerdict =
  | { ok: true; basis: "adult" | "consent-on-record" }
  | {
      ok: false;
      /** Branched on by code, never by message text — the same rule this repo
       *  applies to Prisma errors, and for the same reason: the sentence is
       *  copy and gets rewritten by somebody not thinking about a branch. */
      code: "AGE_UNKNOWN" | "CONSENT_MISSING" | "CONSENT_WITHDRAWN" | "CONSENT_REFUSED";
      /** Four reasons, four sentences. One asks for a date of birth and three
       *  ask a parent; a student sent after the wrong one of those messages
       *  support instead of fixing it. */
      message: string;
    };

/** How much a row grants: a refusal, then a withdrawn grant, then a live one.
 *  Used only to break an exact `createdAt` tie, which is a double-submit — when
 *  we cannot tell which came last, the safe answer is the one that grants
 *  less, so input order cannot resolve it permissively. */
function grantRank(row: ParentConsentRow): number {
  return !row.granted ? 0 : row.revokedAt ? 1 : 2;
}

/** A withdrawal in force at `now`. One dated later is scheduled and has not
 *  taken effect; `revokedAt === now` has, and so has an unreadable one, as in
 *  `consentState`. */
function withdrawn(revokedAt: Date | null, now: Date): boolean {
  return revokedAt !== null && !(revokedAt.getTime() > now.getTime());
}

/**
 * Is this row evidence? The twin of `countsAsRecord` in
 * src/lib/student/privacy.ts. A grant counts only when a linked parent or
 * staff put it on record (`grantedByUserId`); a student's own tick or a
 * guardian-email request is the student's claim. A refusal always counts, and
 * so does such a claim once its withdrawal is in force: a no is a no whoever
 * wrote it down.
 */
function countsAsRecord(row: ParentConsentRow, now: Date): boolean {
  if (!row.granted || row.grantedByUserId?.trim()) return true;
  return withdrawn(row.revokedAt, now);
}

/** The newest row; on an exact tie, the one that grants less. A row dated in
 *  the future has not happened yet, so it cannot be relied on; clock skew must
 *  not grant anything. */
function newest(records: readonly ParentConsentRow[], now: Date): ParentConsentRow | null {
  let latest: ParentConsentRow | null = null;
  for (const row of records) {
    if (row.createdAt.getTime() > now.getTime()) continue;
    if (!latest) {
      latest = row;
      continue;
    }
    const held = latest.createdAt.getTime();
    const candidate = row.createdAt.getTime();
    if (candidate > held || (candidate === held && grantRank(row) < grantRank(latest))) latest = row;
  }
  return latest;
}

/**
 * May this booking complete?
 *
 * `isMinor === false` passes without looking at a single consent row. Only a
 * known minor needs one, and reading them for an adult would invite somebody
 * to start requiring one.
 */
export function minorConsentVerdict(
  subject: { isMinor: boolean | null; records: readonly ParentConsentRow[] },
  now: Date,
): MinorConsentVerdict {
  if (subject.isMinor === false) return { ok: true, basis: "adult" };
  if (subject.isMinor !== true) {
    return {
      ok: false,
      code: "AGE_UNKNOWN",
      message:
        "We need the student's date of birth first. Add it on your profile — if you are 18 or over, nothing else is needed.",
    };
  }

  // The newest row that counts decides, as `consentState` reads them, so a
  // student's tick or a guardian-email request never outranks a refusal or a
  // withdrawal, however much newer. With nothing that counts, such a request
  // still lets the booking through, as it always has here: it is the row the
  // booking sheet's guardian step (`demoConsentStep` "record") writes before
  // the browser calls this path.
  const counted = subject.records.filter((row) => countsAsRecord(row, now));
  const latest = newest(counted, now) ?? newest(subject.records, now);

  if (!latest) {
    return {
      ok: false,
      code: "CONSENT_MISSING",
      message:
        "This account is under 18, so a parent or guardian has to agree on the student's behalf before a booking is confirmed. They can do it on your account page.",
    };
  }
  if (!latest.granted) {
    return {
      ok: false,
      code: "CONSENT_REFUSED",
      message:
        "A parent or guardian said no to agreeing on this student's behalf, so an under-18 account cannot book. Talk to them, or message us if that answer was recorded by mistake.",
    };
  }
  if (withdrawn(latest.revokedAt, now)) {
    return {
      ok: false,
      code: "CONSENT_WITHDRAWN",
      message:
        "The parent or guardian agreement on this account was withdrawn, so an under-18 account cannot book. A parent can give it again on your account page.",
    };
  }
  return { ok: true, basis: "consent-on-record" };
}

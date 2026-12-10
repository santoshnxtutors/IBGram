import { describe, expect, it } from "vitest";

import {
  MINOR_CONSENT_STATEMENT,
  consentState,
  isMinorAt,
  minorConsentGate,
  minorConsentOutcome,
  type ConsentRecordRow,
} from "@/lib/student/privacy";

/**
 * `isMinorAt` and `minorConsentOutcome` are the two pieces that made
 * `minorConsentGate` callable: one answers the question the gate used to have
 * to be told the answer to, and the other turns each of its four refusals into
 * the thing a caller has to ask for. Both are on the path that decides whether
 * a booking completes for a child, so each case below says which wrong
 * behaviour it is there to stop.
 */

const NOW = Date.UTC(2026, 2, 15, 9, 30); // 2026-03-15 09:30 UTC
const DAY = 24 * 60 * 60_000;

/** A `@db.Date` column, as Prisma hands it back: UTC midnight of the stored
 *  day, with no time of day in it. */
function born(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

describe("isMinorAt", () => {
  it("treats the eighteenth birthday itself as adult", () => {
    // The boundary the whole gate turns on. An off-by-one here asks a
    // nineteen-year-old for a parent's permission, or lets a seventeen-year-old
    // book without one, and the second is the one that matters.
    expect(isMinorAt(born("2008-03-15"), NOW)).toBe(false);
    expect(isMinorAt(born("2008-03-16"), NOW)).toBe(true);
  });

  it("does not let the time of day of `now` move the birthday", () => {
    // The specific bug this guards: reading the columns with local getters
    // instead of UTC ones. `dateOfBirth` is UTC midnight, so in any zone that
    // is not UTC a local read shifts the stored day but not the current
    // instant's, and the day it shifts is the one that decides this. Both
    // instants below are the same calendar day in UTC and must agree.
    expect(isMinorAt(born("2008-03-16"), Date.UTC(2026, 2, 15, 0, 0))).toBe(true);
    expect(isMinorAt(born("2008-03-16"), Date.UTC(2026, 2, 15, 23, 59, 59))).toBe(true);
  });

  it("reads a date that arrived as an ISO string, not only as a Date", () => {
    // A loader hands back a `Date`; a server-to-client payload hands back a
    // string. The age must not depend on which side of that boundary the check
    // happens to run on.
    expect(isMinorAt("2008-03-16", NOW)).toBe(true);
    expect(isMinorAt("2008-03-16T00:00:00.000Z", NOW)).toBe(true);
  });

  it("answers `null` rather than `false` for every value it cannot trust", () => {
    // Each of these is "we do not know", and the gate turns that into
    // `age-unknown`, which asks. Returning `false` — adult — for any of them
    // would let a typo clear a consent requirement, which is the one failure
    // mode that would make this function worse than having no function.
    expect(isMinorAt(null, NOW)).toBeNull(); // nobody has filled it in
    expect(isMinorAt(undefined, NOW)).toBeNull(); // no StudentProfile row at all
    expect(isMinorAt("not a date", NOW)).toBeNull(); // unreadable column
    expect(isMinorAt(born("2027-01-01"), NOW)).toBeNull(); // dated in the future
    expect(isMinorAt(born("1850-01-01"), NOW)).toBeNull(); // a slipped digit
  });

  it("cannot establish an age against an unreadable clock", () => {
    expect(isMinorAt(born("2008-03-16"), Number.NaN)).toBeNull();
  });
});

describe("minorConsentOutcome", () => {
  it("says nothing on a pass, and keeps the two bases apart", () => {
    // `message` is null rather than an empty string so a caller cannot render
    // a blank banner over a booking that was fine.
    expect(minorConsentOutcome({ ok: true, basis: "adult" })).toEqual({
      ok: true,
      code: "ADULT",
      ask: null,
      message: null,
    });
    expect(minorConsentOutcome({ ok: true, basis: "consent-on-record" }).code).toBe("CONSENT_ON_RECORD");
  });

  it("asks for a date of birth when the age is unknown, and for a parent otherwise", () => {
    // The reason the four refusals are not collapsed into "consent required".
    // `age-unknown` is cleared by the student in one field on their own
    // profile; the other three can only be cleared by a parent. Pointing the
    // student at the wrong one of those is how somebody ends up messaging
    // support about a form they could have filled in.
    expect(minorConsentOutcome({ ok: false, reason: "age-unknown" }).ask).toBe("date-of-birth");
    expect(minorConsentOutcome({ ok: false, reason: "consent-missing" }).ask).toBe("parent-consent");
    expect(minorConsentOutcome({ ok: false, reason: "consent-withdrawn" }).ask).toBe("parent-consent");
    expect(minorConsentOutcome({ ok: false, reason: "consent-refused" }).ask).toBe("parent-consent");
  });

  it("gives each refusal its own code and its own sentence", () => {
    // Callers branch on `code` (checkout lets `AGE_UNKNOWN` through because a
    // webhook cannot ask anybody anything), so two reasons sharing a code
    // would silently widen that exemption. Four distinct sentences, because a
    // shared one cannot tell a student what to do.
    const reasons = ["age-unknown", "consent-missing", "consent-withdrawn", "consent-refused"] as const;
    const outcomes = reasons.map((reason) => minorConsentOutcome({ ok: false, reason }));
    expect(new Set(outcomes.map((o) => o.code)).size).toBe(4);
    expect(new Set(outcomes.map((o) => o.message)).size).toBe(4);
    expect(outcomes.every((o) => o.ok === false && o.message.length > 0)).toBe(true);
  });

  it("never reports a refusal as ok", () => {
    // This function explains the gate's decision; it must not be able to
    // soften one. Every call site reads `ok` before it reads anything else.
    expect(minorConsentOutcome({ ok: false, reason: "consent-missing" }).ok).toBe(false);
  });
});

describe("the gate, end to end from a date of birth", () => {
  function granted(over: Partial<ConsentRecordRow> = {}): ConsentRecordRow {
    return {
      kind: "parent-for-minor",
      granted: true,
      statement: MINOR_CONSENT_STATEMENT,
      createdAt: NOW - 30 * DAY,
      revokedAt: null,
      grantedByUserId: "parent_1",
      ...over,
    };
  }

  /** Exactly what both call sites do: read a date of birth, read the consent
   *  rows, and ask. */
  function decide(dateOfBirth: Date | null, records: ConsentRecordRow[]) {
    return minorConsentOutcome(minorConsentGate({ isMinor: isMinorAt(dateOfBirth, NOW) }, records, NOW));
  }

  it("lets an adult through with no consent row at all", () => {
    expect(decide(born("2000-01-01"), []).ok).toBe(true);
  });

  it("stops a minor whose parent has not agreed", () => {
    expect(decide(born("2012-06-01"), []).code).toBe("CONSENT_MISSING");
  });

  it("lets a minor through on a recorded agreement", () => {
    expect(decide(born("2012-06-01"), [granted()])).toEqual({
      ok: true,
      code: "CONSENT_ON_RECORD",
      ask: null,
      message: null,
    });
  });

  it("stops the same minor once that agreement is withdrawn", () => {
    expect(decide(born("2012-06-01"), [granted({ revokedAt: NOW - DAY })]).code).toBe("CONSENT_WITHDRAWN");
  });

  it("asks for the date of birth, not the parent, when the profile has none", () => {
    // The common case today: the column is new and almost no account has it.
    // Reporting that as `CONSENT_MISSING` would send every one of them looking
    // for a parent to chase.
    expect(decide(null, []).code).toBe("AGE_UNKNOWN");
    expect(decide(null, [granted()]).code).toBe("AGE_UNKNOWN");
  });

  it("stores and renders one statement, so the record can be produced later", () => {
    // `ConsentRecord.statement` only has value if it holds the words that were
    // on screen. The form and the write both read this constant; this pins that
    // what comes back out of `consentState` is that same text.
    const status = consentState([granted()], NOW).consents.find((c) => c.kind === "parent-for-minor");
    expect(status?.statement).toBe(MINOR_CONSENT_STATEMENT);
  });
});

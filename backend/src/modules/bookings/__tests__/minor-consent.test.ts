// @vitest-environment node
import { describe, expect, it } from "vitest";

import { isMinorAt, minorConsentVerdict, type ParentConsentRow } from "../minor-consent";

/**
 * The Express copy of §S6's gate.
 *
 * It is a copy because `backend/tsconfig.json` cannot reach the Next app's
 * `src`, which `minor-consent.ts` says at length. A duplicated rule only stays
 * trustworthy if the duplicate is exercised, so this file covers the same
 * cases `src/lib/student/__tests__/minor-consent.test.ts` covers, and the two
 * must be kept in step until the rule lives in `@ibgram/shared`.
 */

const NOW = new Date(Date.UTC(2026, 2, 15, 9, 30)); // 2026-03-15 09:30 UTC
const DAY = 24 * 60 * 60_000;

/** A `@db.Date` column as Prisma hands it back: UTC midnight, no time of day. */
function born(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

/** A linked parent's own grant; see "who gave it" for the rows that are not. */
function row(over: Partial<ParentConsentRow> = {}): ParentConsentRow {
  return {
    granted: true,
    revokedAt: null,
    createdAt: new Date(NOW.getTime() - 30 * DAY),
    grantedByUserId: "parent_1",
    ...over,
  };
}

describe("isMinorAt", () => {
  it("treats the eighteenth birthday itself as adult", () => {
    // An off-by-one on this boundary either asks an adult for a parent's
    // permission or lets a seventeen-year-old book without one, and the second
    // is the one §S6 exists to stop.
    expect(isMinorAt(born("2008-03-15"), NOW)).toBe(false);
    expect(isMinorAt(born("2008-03-16"), NOW)).toBe(true);
  });

  it("does not let the time of day of `now` move the birthday", () => {
    // Guards against reading either column with local getters. `dateOfBirth` is
    // UTC midnight, so outside UTC a local read shifts the stored day but not
    // the current instant's — and that day decides this.
    expect(isMinorAt(born("2008-03-16"), new Date(Date.UTC(2026, 2, 15, 0, 0)))).toBe(true);
    expect(isMinorAt(born("2008-03-16"), new Date(Date.UTC(2026, 2, 15, 23, 59, 59)))).toBe(true);
  });

  it("answers `null` rather than `false` for anything it cannot trust", () => {
    // Every one of these is "we do not know", and the verdict turns that into
    // AGE_UNKNOWN, which asks. Answering "adult" to any of them would let a
    // typo clear the consent requirement.
    expect(isMinorAt(null, NOW)).toBeNull(); // never filled in
    expect(isMinorAt(undefined, NOW)).toBeNull(); // no StudentProfile row
    expect(isMinorAt(new Date("not a date"), NOW)).toBeNull(); // unreadable
    expect(isMinorAt(born("2027-01-01"), NOW)).toBeNull(); // in the future
    expect(isMinorAt(born("1850-01-01"), NOW)).toBeNull(); // a slipped digit
  });
});

describe("minorConsentVerdict", () => {
  it("passes an adult without looking at a consent row", () => {
    expect(minorConsentVerdict({ isMinor: false, records: [] }, NOW)).toEqual({ ok: true, basis: "adult" });
  });

  it("asks for a date of birth when there is none, even with an agreement on file", () => {
    // The common case while the column is new. If this said CONSENT_MISSING,
    // every existing account would be sent looking for a parent to chase over
    // a field the student can fill in themselves.
    expect(minorConsentVerdict({ isMinor: null, records: [row()] }, NOW).ok).toBe(false);
    const verdict = minorConsentVerdict({ isMinor: null, records: [row()] }, NOW);
    expect(verdict.ok === false && verdict.code).toBe("AGE_UNKNOWN");
  });

  it("separates missing, refused and withdrawn", () => {
    // `createBooking` lets AGE_UNKNOWN through and refuses these three, so a
    // shared code between any two of them would widen that exemption silently.
    const codeFor = (records: ParentConsentRow[]) => {
      const verdict = minorConsentVerdict({ isMinor: true, records }, NOW);
      return verdict.ok === false ? verdict.code : "OK";
    };
    expect(codeFor([])).toBe("CONSENT_MISSING");
    expect(codeFor([row({ granted: false })])).toBe("CONSENT_REFUSED");
    expect(codeFor([row({ revokedAt: new Date(NOW.getTime() - DAY) })])).toBe("CONSENT_WITHDRAWN");
    expect(codeFor([row()])).toBe("OK");
  });

  it("treats a withdrawal dated in the future as not yet in force", () => {
    // A scheduled withdrawal is not a withdrawal. The consent stands until the
    // instant it names, and `revokedAt === now` is the first instant it does
    // not — the same boundary the shared implementation uses.
    const scheduled = [row({ revokedAt: NOW })];
    expect(minorConsentVerdict({ isMinor: true, records: scheduled }, new Date(NOW.getTime() - 1)).ok).toBe(true);
    expect(minorConsentVerdict({ isMinor: true, records: scheduled }, NOW).ok).toBe(false);
  });

  it("ignores a consent row dated in the future", () => {
    // Clock skew on a write must not be able to grant anything. A row that has
    // not happened yet cannot be the evidence a booking relies on.
    const verdict = minorConsentVerdict(
      { isMinor: true, records: [row({ createdAt: new Date(NOW.getTime() + DAY) })] },
      NOW,
    );
    expect(verdict.ok === false && verdict.code).toBe("CONSENT_MISSING");
  });

  it("resolves two rows written in the same millisecond towards the lesser grant", () => {
    // A double-submit. When the timestamps cannot tell us which came last, the
    // answer that grants less is the safe one — otherwise the verdict would
    // depend on the order the rows came back from Postgres.
    const sameInstant = new Date(NOW.getTime() - DAY);
    const pair = [row({ createdAt: sameInstant }), row({ createdAt: sameInstant, granted: false })];
    expect(minorConsentVerdict({ isMinor: true, records: pair }, NOW).ok).toBe(false);
    expect(minorConsentVerdict({ isMinor: true, records: [...pair].reverse() }, NOW).ok).toBe(false);
  });

  it("takes the newest row, so re-consenting after a withdrawal works", () => {
    // Consent rows are appended and never edited, which is what keeps the
    // withdrawal visible on the record. That only works if the newest row is
    // the one in force.
    const records = [
      row({ createdAt: new Date(NOW.getTime() - 10 * DAY), revokedAt: new Date(NOW.getTime() - 9 * DAY) }),
      row({ createdAt: new Date(NOW.getTime() - DAY) }),
    ];
    expect(minorConsentVerdict({ isMinor: true, records }, NOW)).toEqual({ ok: true, basis: "consent-on-record" });
  });
});

describe("who gave it (`countsAsRecord` in src/lib/student/privacy.ts)", () => {
  // A student's own tick and a guardian-email request carry no grantor. With
  // nothing else on file, the request is what lets a demo request through
  // here, but neither may ever outrank a no.
  const codeFor = (records: ParentConsentRow[]) => {
    const verdict = minorConsentVerdict({ isMinor: true, records }, NOW);
    return verdict.ok === false ? verdict.code : "OK";
  };
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
  const request = (days: number, over: Partial<ParentConsentRow> = {}) =>
    row({ grantedByUserId: null, createdAt: daysAgo(days), ...over });

  it("refuses when staff withdrew an older guardian-email request, whatever a newer one says", () => {
    // Review: the Next gate refused here, and this one passed on the newer,
    // pending request, so a direct call to createBooking got through.
    const records = [request(10, { revokedAt: daysAgo(2) }), request(1)];
    expect(codeFor(records)).toBe("CONSENT_WITHDRAWN");
    expect(codeFor([...records].reverse())).toBe("CONSENT_WITHDRAWN");
  });

  it("refuses when a parent said no, however much newer the student's own tick is", () => {
    expect(codeFor([row({ granted: false, createdAt: daysAgo(5) }), request(1)])).toBe("CONSENT_REFUSED");
  });

  it("still lets a guardian-email request through when nothing that counts says no", () => {
    expect(codeFor([request(1)])).toBe("OK");
    // A withdrawal dated later is not in force yet, so it is not a no yet.
    expect(codeFor([request(1, { revokedAt: new Date(NOW.getTime() + DAY) })])).toBe("OK");
  });

  it("lets a linked parent's grant made after a refusal count", () => {
    expect(codeFor([row({ granted: false, createdAt: daysAgo(5) }), row({ createdAt: daysAgo(1) })])).toBe("OK");
  });
});

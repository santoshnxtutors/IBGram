import { describe, expect, it } from "vitest";

import {
  consentState,
  dataExportManifest,
  deletionPlan,
  minorConsentGate,
  CONSENT_KINDS,
  DELETION_WINDOW_DAYS,
  EXPORT_SECTIONS,
  STAFF_REVIEW_NOTICE,
  type ConsentRecordRow,
} from "@/lib/student/privacy";

const NOW = Date.UTC(2026, 2, 15, 9, 30);
const DAY = 24 * 60 * 60_000;

function record(over: Partial<ConsentRecordRow> = {}): ConsentRecordRow {
  return {
    kind: "parent-for-minor",
    granted: true,
    statement: "I agree to my child taking classes with IBGram.",
    createdAt: NOW - 10 * DAY,
    revokedAt: null,
    // A linked parent's own grant; see "who gave it" below for the rows that are not.
    grantedByUserId: "parent_1",
    ...over,
  };
}

function statusFor(records: ConsentRecordRow[], kind: string, now = NOW) {
  return consentState(records, now).consents.find((c) => c.kind === kind);
}

describe("consentState", () => {
  it("reports every kind as missing when nothing is on record", () => {
    const state = consentState([], NOW);
    expect(state.consents.map((c) => c.kind)).toEqual([...CONSENT_KINDS]);
    expect(state.consents.every((c) => c.state === "missing")).toBe(true);
    expect(state.missing).toEqual([...CONSENT_KINDS]);
    expect(state.unrecognised).toEqual([]);
  });

  it("treats a null record list as nothing on record", () => {
    expect(consentState(null, NOW).missing).toEqual([...CONSENT_KINDS]);
  });

  it("keeps the wording that was actually shown, with the date it was given", () => {
    const status = statusFor([record()], "parent-for-minor");
    expect(status).toEqual({
      kind: "parent-for-minor",
      state: "granted",
      statement: "I agree to my child taking classes with IBGram.",
      grantedAt: NOW - 10 * DAY,
      withdrawnAt: null,
    });
  });

  it("reports a blank statement as absent rather than as empty text", () => {
    expect(statusFor([record({ statement: "   " })], "parent-for-minor")?.statement).toBeNull();
  });

  it("separates a refusal from a withdrawal", () => {
    expect(statusFor([record({ granted: false })], "parent-for-minor")).toMatchObject({
      state: "refused",
      grantedAt: null,
      withdrawnAt: null,
    });
  });

  it("is withdrawn at the exact instant of revokedAt", () => {
    expect(statusFor([record({ revokedAt: NOW })], "parent-for-minor")).toMatchObject({
      state: "withdrawn",
      withdrawnAt: NOW,
    });
  });

  it("is still granted while a scheduled withdrawal is in the future", () => {
    expect(statusFor([record({ revokedAt: NOW + 1 })], "parent-for-minor")).toMatchObject({
      state: "granted",
      withdrawnAt: null,
    });
  });

  it("takes the latest record per kind, in either direction", () => {
    const withdrawn = statusFor(
      [record({ createdAt: NOW - 20 * DAY }), record({ createdAt: NOW - DAY, revokedAt: NOW - DAY })],
      "parent-for-minor",
    );
    expect(withdrawn?.state).toBe("withdrawn");

    const regranted = statusFor(
      [record({ createdAt: NOW - 20 * DAY, revokedAt: NOW - 19 * DAY }), record({ createdAt: NOW - DAY })],
      "parent-for-minor",
    );
    expect(regranted?.state).toBe("granted");
    expect(regranted?.grantedAt).toBe(NOW - DAY);
  });

  it("resolves a same-millisecond double submit towards the lesser grant, whatever the input order", () => {
    const grant = record({ createdAt: NOW - DAY });
    const refusal = record({ createdAt: NOW - DAY, granted: false });
    expect(statusFor([grant, refusal], "parent-for-minor")?.state).toBe("refused");
    expect(statusFor([refusal, grant], "parent-for-minor")?.state).toBe("refused");

    const revoked = record({ createdAt: NOW - DAY, revokedAt: NOW - DAY });
    expect(statusFor([grant, revoked], "parent-for-minor")?.state).toBe("withdrawn");
    expect(statusFor([revoked, grant], "parent-for-minor")?.state).toBe("withdrawn");
  });

  it("ignores a record dated in the future, so clock skew cannot grant anything", () => {
    expect(statusFor([record({ createdAt: NOW + 1 })], "parent-for-minor")?.state).toBe("missing");
  });

  it("ignores a record whose date cannot be read, and asks again", () => {
    expect(statusFor([record({ createdAt: "sometime last year" })], "parent-for-minor")?.state).toBe("missing");
  });

  it("treats an unreadable revokedAt as a withdrawal in force", () => {
    expect(statusFor([record({ revokedAt: "???" })], "parent-for-minor")).toMatchObject({
      state: "withdrawn",
      withdrawnAt: null,
    });
  });

  it("surfaces a kind it no longer recognises instead of honouring or hiding it", () => {
    const state = consentState([record({ kind: "sms-blast" })], NOW);
    expect(state.unrecognised).toEqual(["sms-blast"]);
    expect(state.missing).toContain("parent-for-minor");
  });

  it("normalises the case and padding of a stored kind", () => {
    expect(statusFor([record({ kind: " Marketing " })], "marketing")?.state).toBe("granted");
  });

  it("reports everything missing when the clock itself is unreadable", () => {
    const state = consentState([record()], "not a time");
    expect(state.missing).toEqual([...CONSENT_KINDS]);
  });
});

describe("minorConsentGate", () => {
  it("lets an adult book without any parental consent", () => {
    expect(minorConsentGate({ isMinor: false }, [], NOW)).toEqual({ ok: true, basis: "adult" });
  });

  it("will not guess at an unknown age", () => {
    expect(minorConsentGate({ isMinor: null }, [record()], NOW)).toEqual({ ok: false, reason: "age-unknown" });
  });

  it("lets a minor book once parental consent is on record", () => {
    expect(minorConsentGate({ isMinor: true }, [record()], NOW)).toEqual({
      ok: true,
      basis: "consent-on-record",
    });
  });

  it("blocks a minor with no consent, a withdrawn one, or a refused one", () => {
    expect(minorConsentGate({ isMinor: true }, [], NOW)).toEqual({ ok: false, reason: "consent-missing" });
    expect(minorConsentGate({ isMinor: true }, [record({ revokedAt: NOW - DAY })], NOW)).toEqual({
      ok: false,
      reason: "consent-withdrawn",
    });
    expect(minorConsentGate({ isMinor: true }, [record({ granted: false })], NOW)).toEqual({
      ok: false,
      reason: "consent-refused",
    });
  });

  it("is not satisfied by a consent of another kind", () => {
    const gate = minorConsentGate({ isMinor: true }, [record({ kind: "marketing" })], NOW);
    expect(gate).toEqual({ ok: false, reason: "consent-missing" });
  });

  it("blocks from the exact millisecond the parent withdraws", () => {
    const withdrawn = [record({ revokedAt: NOW })];
    expect(minorConsentGate({ isMinor: true }, withdrawn, NOW - 1).ok).toBe(true);
    expect(minorConsentGate({ isMinor: true }, withdrawn, NOW).ok).toBe(false);
  });
});

describe("dataExportManifest", () => {
  it("lists every section once, with a unique file per section", () => {
    const manifest = dataExportManifest({ studentId: "stu_1" }, NOW);
    expect(manifest.sections.map((s) => s.key)).toEqual([...EXPORT_SECTIONS]);
    expect(new Set(manifest.sections.map((s) => s.file)).size).toBe(EXPORT_SECTIONS.length);
    expect(manifest.sections.every((s) => s.models.length > 0 && s.label.trim().length > 0)).toBe(true);
  });

  it("stamps the time it was asked for, from Date or epoch alike", () => {
    expect(dataExportManifest({ studentId: "stu_1" }, NOW).generatedAt).toBe(NOW);
    expect(dataExportManifest({ studentId: "stu_1" }, new Date(NOW)).generatedAt).toBe(NOW);
  });

  it("marks a section empty only when it was counted at zero", () => {
    const manifest = dataExportManifest({ studentId: "stu_1", counts: { money: 0, classes: 4 } }, NOW);
    const byKey = new Map(manifest.sections.map((s) => [s.key, s]));
    expect(byKey.get("money")).toMatchObject({ count: 0, included: false });
    expect(byKey.get("classes")).toMatchObject({ count: 4, included: true });
    // Never counted is not empty: leaving it out would drop real rows.
    expect(byKey.get("messages")).toMatchObject({ count: null, included: true });
  });

  it("treats a broken count as uncounted rather than as empty", () => {
    const manifest = dataExportManifest(
      { studentId: "stu_1", counts: { money: Number.NaN } as Record<"money", number> },
      NOW,
    );
    expect(manifest.sections.find((s) => s.key === "money")).toMatchObject({ count: null, included: true });
  });

  it("discloses what is left out, with a reason for each", () => {
    const { excluded } = dataExportManifest({ studentId: "stu_1" }, NOW);
    expect(excluded.length).toBeGreaterThan(0);
    expect(excluded.every((e) => e.reason.trim().length > 20)).toBe(true);
    expect(excluded.map((e) => e.key)).toContain("card-details");
  });

  it("includes the section the staff-review notice points at", () => {
    const manifest = dataExportManifest({ studentId: "stu_1" }, NOW);
    const accessLog = manifest.sections.find((s) => s.key === "access-log");
    expect(accessLog).toBeDefined();
    expect(STAFF_REVIEW_NOTICE).toContain(accessLog?.label ?? "never");
  });
});

describe("deletionPlan", () => {
  it("opens a thirty-day window the student can still cancel inside", () => {
    const plan = deletionPlan({ studentId: "stu_1" }, NOW);
    expect(DELETION_WINDOW_DAYS).toBe(30);
    expect(plan.requestedAt).toBe(NOW);
    expect(plan.erasesAt).toBe(NOW + 30 * DAY);
    expect(plan.cancellableUntil).toBe(plan.erasesAt);
  });

  it("gives a reason for everything it does not erase", () => {
    const plan = deletionPlan({ studentId: "stu_1" }, NOW);
    // The filter narrows the union to the variants that carry `reason`, which
    // is the type doing the work: an item kept without a reason would not
    // compile, so this only has to prove the reason is a real sentence.
    const kept = plan.items.filter((i) => i.disposition !== "erased");
    expect(kept.length).toBeGreaterThan(0);
    for (const item of kept) {
      expect(item.reason.trim().length).toBeGreaterThan(20);
    }
  });

  it("keeps the money records and says plainly that the name stays on them", () => {
    const money = deletionPlan({ studentId: "stu_1" }, NOW).items.find((i) => i.key === "money");
    expect(money?.disposition).toBe("retained");
    expect(money?.disposition !== "erased" && money?.reason).toMatch(/name it was issued to/i);
    expect(money?.models).toContain("Invoice");
  });

  it("keeps the consent records, because they are the proof of what was agreed", () => {
    const consents = deletionPlan({ studentId: "stu_1" }, NOW).items.find((i) => i.key === "consents");
    expect(consents?.disposition).toBe("retained");
    expect(consents?.models).toEqual(["ConsentRecord"]);
  });

  it("erases the account, the sessions and the messages outright", () => {
    const plan = deletionPlan({ studentId: "stu_1" }, NOW);
    for (const key of ["account", "sessions", "messages", "attendance"]) {
      expect(plan.items.find((i) => i.key === key)?.disposition).toBe("erased");
    }
  });

  it("warns that a published review survives with the link cut", () => {
    const reviews = deletionPlan({ studentId: "stu_1" }, NOW).items.find((i) => i.key === "reviews");
    expect(reviews?.disposition).toBe("anonymised");
  });

  it("names each item once, so the page cannot show a duplicate row", () => {
    const keys = deletionPlan({ studentId: "stu_1" }, NOW).items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("lists the same items for an account with no history, since that is what changes a mind", () => {
    const a = deletionPlan({ studentId: "stu_1" }, NOW).items.map((i) => i.key);
    const b = deletionPlan({ studentId: "stu_new" }, NOW + 5 * DAY).items.map((i) => i.key);
    expect(a).toEqual(b);
  });
});

describe("who gave it", () => {
  // Audit: a student could tick the box on their own account page, and the
  // demo sheet wrote a "granted" row from an email the student typed. Both
  // satisfied the paid-package gate.
  const minor = { isMinor: true };

  it("does not count a parent-for-minor grant nobody but the student put on record", () => {
    const selfTicked = record({ grantedByUserId: null });
    expect(statusFor([selfTicked], "parent-for-minor")?.state).toBe("missing");
    expect(minorConsentGate(minor, [selfTicked], NOW)).toEqual({ ok: false, reason: "consent-missing" });
  });

  it("does not count a guardian-email request, pending or confirmed", () => {
    const pending = record({ grantedByUserId: undefined });
    expect(minorConsentGate(minor, [pending], NOW)).toEqual({ ok: false, reason: "consent-missing" });
  });

  it("counts a linked parent's grant, and a later self-tick cannot override a parent's refusal", () => {
    expect(minorConsentGate(minor, [record()], NOW)).toEqual({ ok: true, basis: "consent-on-record" });
    const refusal = record({ granted: false, grantedByUserId: null, createdAt: NOW - 5 * DAY });
    const selfTick = record({ grantedByUserId: null, createdAt: NOW - DAY });
    expect(minorConsentGate(minor, [refusal, selfTick], NOW)).toEqual({ ok: false, reason: "consent-refused" });
  });

  it("leaves every other kind as it was", () => {
    expect(statusFor([record({ kind: "marketing", grantedByUserId: null })], "marketing")?.state).toBe("granted");
  });

  it("counts staff withdrawing a grant nobody but the student put on record, once it is in force", () => {
    // Review: the withdrawn row was skipped, so the sheet read "missing" and
    // asked for any email again instead of refusing.
    const withdrawn = record({ grantedByUserId: null, revokedAt: NOW - DAY });
    expect(minorConsentGate(minor, [withdrawn], NOW)).toEqual({ ok: false, reason: "consent-withdrawn" });
    // A withdrawal dated later must not turn the row into a live grant meanwhile.
    const scheduled = record({ grantedByUserId: null, revokedAt: NOW + DAY });
    expect(minorConsentGate(minor, [scheduled], NOW)).toEqual({ ok: false, reason: "consent-missing" });
  });
});

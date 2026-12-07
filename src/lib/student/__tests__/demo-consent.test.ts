import { describe, expect, it } from "vitest";

import { demoConsentStep, GUARDIAN_ASK } from "../demo-consent";
import { minorConsentOutcome } from "../privacy";

const adult = minorConsentOutcome({ ok: true, basis: "adult" });
const unknown = minorConsentOutcome({ ok: false, reason: "age-unknown" });
const missing = minorConsentOutcome({ ok: false, reason: "consent-missing" });
const withdrawn = minorConsentOutcome({ ok: false, reason: "consent-withdrawn" });

describe("demoConsentStep", () => {
  it("lets adults and unknown ages through, as the request path does", () => {
    expect(demoConsentStep(adult, {}, "s@x.com")).toEqual({ kind: "proceed" });
    expect(demoConsentStep(unknown, {}, "s@x.com")).toEqual({ kind: "proceed" });
  });

  it("asks for the guardian when an under-18 has nothing on record", () => {
    expect(demoConsentStep(missing, {}, "s@x.com")).toEqual({ kind: "ask", message: GUARDIAN_ASK });
  });

  it("needs both a real email and the tick, and not the student's own address", () => {
    expect(demoConsentStep(missing, { guardianEmail: "parent@x.com", guardianConsent: false }, "s@x.com")).toMatchObject({
      kind: "ask",
      message: "A parent or guardian has to tick the agreement.",
    });
    expect(demoConsentStep(missing, { guardianEmail: "nope", guardianConsent: true }, "s@x.com")).toMatchObject({ kind: "ask" });
    expect(demoConsentStep(missing, { guardianEmail: " S@X.com ", guardianConsent: true }, "s@x.com")).toMatchObject({
      kind: "ask",
      message: "Use your parent or guardian's own email address, not yours.",
    });
  });

  it("records a valid agreement, normalised", () => {
    expect(demoConsentStep(missing, { guardianEmail: " Parent@X.com ", guardianConsent: true }, "s@x.com")).toEqual({
      kind: "record",
      guardianEmail: "parent@x.com",
    });
  });

  it("never lets the sheet override a parent who said no", () => {
    expect(demoConsentStep(withdrawn, { guardianEmail: "parent@x.com", guardianConsent: true }, "s@x.com")).toEqual({
      kind: "refuse",
      message: withdrawn.message,
    });
  });
});

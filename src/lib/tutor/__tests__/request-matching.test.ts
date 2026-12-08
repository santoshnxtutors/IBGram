import { describe, expect, expectTypeOf, it } from "vitest";

import {
  type MatchableTutor,
  MatchError,
  type OpenRequest,
  type StudentContact,
  type UnmaskedRequest,
  maskRequest,
  matchOpenRequests,
  unmaskRequest,
} from "../request-matching";

/**
 * The plan names three claims: matching respects subject, curriculum, city,
 * mode and duty; an unverified tutor sees nothing; PII is masked until
 * acceptance.
 *
 * The third is enforced by the TYPES, not by a runtime check, so it is tested
 * both ways — `expectTypeOf` proves a masked request has no `student` property
 * to leak, and the runtime assertions prove the only door checks its paperwork.
 */

const CONTACT: StudentContact = {
  name: "Aarav Mehta",
  email: "aarav.mehta@example.com",
  phone: "+91 98100 00000",
};

const request = (overrides: Partial<OpenRequest> = {}): OpenRequest => ({
  id: "req_1",
  subjectSlug: "mathematics",
  subjectName: "Mathematics",
  curriculum: "IB",
  citySlug: "gurgaon",
  areaName: "Sector 54",
  mode: "online",
  grade: "IB DP Year 1",
  budgetBand: "1500-2000",
  urgency: "this-week",
  createdAt: new Date("2026-03-01T09:00:00Z"),
  student: CONTACT,
  ...overrides,
});

const tutor = (overrides: Partial<MatchableTutor> = {}): MatchableTutor => ({
  tutorId: "tut_1",
  verified: true,
  listed: true,
  acceptingStudents: true,
  subjectSlugs: ["mathematics", "physics"],
  curricula: ["IB"],
  citySlugs: ["gurgaon"],
  modes: ["online", "home"],
  ...overrides,
});

describe("an unverified tutor sees nothing", () => {
  it("returns an empty feed however well the request matches", () => {
    const verdict = matchOpenRequests(tutor({ verified: false }), [request()]);

    expect(verdict.requests).toEqual([]);
    expect(verdict.blockedBy).toBe("unverified");
    expect(verdict.emptyReason).toContain("verification");
  });

  it("is checked before anything else, so a perfect match is still nothing", () => {
    const perfect = [request(), request({ id: "req_2", subjectSlug: "physics" })];

    expect(matchOpenRequests(tutor({ verified: false }), perfect).requests).toHaveLength(0);
    expect(matchOpenRequests(tutor(), perfect).requests).toHaveLength(2);
  });
});

describe("a paused or unapproved profile sees nothing", () => {
  it("returns an empty feed with its own reason, ahead of duty", () => {
    // Off duty as well, so the order is proven: "paused" is the real reason.
    const verdict = matchOpenRequests(tutor({ listed: false, acceptingStudents: false }), [request()]);

    expect(verdict.requests).toEqual([]);
    expect(verdict.blockedBy).toBe("paused");
    expect(verdict.emptyReason).toContain("paused");
  });

  it("still reports verification first", () => {
    expect(matchOpenRequests(tutor({ verified: false, listed: false }), [request()]).blockedBy).toBe("unverified");
  });
});

describe("duty", () => {
  it("stops sending work to a tutor who has marked themselves full", () => {
    const verdict = matchOpenRequests(tutor({ acceptingStudents: false }), [request()]);

    expect(verdict.requests).toEqual([]);
    expect(verdict.blockedBy).toBe("off-duty");
    expect(verdict.emptyReason).toContain("full");
  });

  it("explains an empty feed rather than showing an empty box", () => {
    expect(matchOpenRequests(tutor({ subjectSlugs: [] }), [request()]).emptyReason).toContain(
      "subjects you teach",
    );
    expect(
      matchOpenRequests(tutor(), [request({ subjectSlug: "chemistry" })]).emptyReason,
    ).toContain("No open requests match");
  });
});

describe("subject, curriculum, city and mode", () => {
  it("matches on subject and rejects a subject the tutor does not teach", () => {
    expect(matchOpenRequests(tutor(), [request({ subjectSlug: "chemistry" })]).requests).toEqual([]);
    expect(matchOpenRequests(tutor(), [request({ subjectSlug: "Physics" })]).requests).toHaveLength(
      1,
    );
  });

  it("rejects a curriculum the tutor does not teach", () => {
    expect(matchOpenRequests(tutor(), [request({ curriculum: "IGCSE" })]).requests).toEqual([]);
  });

  it("lets BOTH match either way round", () => {
    const both = tutor({ curricula: ["BOTH"] });
    expect(matchOpenRequests(both, [request({ curriculum: "IGCSE" })]).requests).toHaveLength(1);
    expect(matchOpenRequests(both, [request({ curriculum: "IB" })]).requests).toHaveLength(1);
    expect(
      matchOpenRequests(tutor({ curricula: ["IGCSE"] }), [request({ curriculum: "BOTH" })]).requests,
    ).toHaveLength(1);
  });

  it("ignores the city for an online request", () => {
    // The normal case here: a Gurgaon tutor teaching a family in Dubai.
    const verdict = matchOpenRequests(tutor(), [request({ mode: "online", citySlug: "dubai" })]);
    expect(verdict.requests).toHaveLength(1);
  });

  it("requires the city for an in-person request", () => {
    expect(
      matchOpenRequests(tutor(), [request({ mode: "home", citySlug: "mumbai" })]).requests,
    ).toEqual([]);
    expect(
      matchOpenRequests(tutor(), [request({ mode: "home", citySlug: "gurgaon" })]).requests,
    ).toHaveLength(1);
  });

  it("will not match an in-person request with no city at all", () => {
    expect(matchOpenRequests(tutor(), [request({ mode: "home", citySlug: null })]).requests).toEqual(
      [],
    );
  });

  it("rejects a mode the tutor does not offer", () => {
    const onlineOnly = tutor({ modes: ["online"] });
    expect(matchOpenRequests(onlineOnly, [request({ mode: "home" })]).requests).toEqual([]);
    expect(matchOpenRequests(onlineOnly, [request({ mode: "online" })]).requests).toHaveLength(1);
  });

  it("treats online-plus-home as hybrid", () => {
    expect(matchOpenRequests(tutor(), [request({ mode: "hybrid" })]).requests).toHaveLength(1);
    expect(
      matchOpenRequests(tutor({ modes: ["online"] }), [request({ mode: "hybrid" })]).requests,
    ).toEqual([]);
  });

  it("puts the most urgent first and the longest-waiting first within that", () => {
    const feed = matchOpenRequests(tutor(), [
      request({ id: "flexible", urgency: "flexible", createdAt: new Date("2026-02-01T09:00:00Z") }),
      request({ id: "newer", urgency: "immediate", createdAt: new Date("2026-03-05T09:00:00Z") }),
      request({ id: "older", urgency: "immediate", createdAt: new Date("2026-03-01T09:00:00Z") }),
    ]);

    expect(feed.requests.map((r) => r.id)).toEqual(["older", "newer", "flexible"]);
  });
});

describe("PII is masked until the match is accepted", () => {
  it("carries no contact details at all in the feed", () => {
    const [masked] = matchOpenRequests(tutor(), [request()]).requests;

    expect(masked.visibility).toBe("masked");
    expect(masked.studentInitial).toBe("A.");
    // Not "null" — absent. There is no field for a leak to land in.
    expect("student" in masked).toBe(false);
    expect(JSON.stringify(masked)).not.toContain("98100");
    expect(JSON.stringify(masked)).not.toContain("example.com");
  });

  it("keeps the facts a tutor needs to decide", () => {
    const [masked] = matchOpenRequests(tutor(), [request()]).requests;

    expect(masked.areaName).toBe("Sector 54");
    expect(masked.grade).toBe("IB DP Year 1");
    expect(masked.budgetBand).toBe("1500-2000");
  });

  it("will not let a surface typed for the full record be handed a masked one", () => {
    const masked = maskRequest(request());

    expectTypeOf(masked).not.toMatchTypeOf<UnmaskedRequest>();
    expectTypeOf<UnmaskedRequest>().toHaveProperty("student");
    // @ts-expect-error — a masked request has no student to read.
    expect(masked.student).toBeUndefined();
  });

  it("reveals the contact details once the family has accepted", () => {
    const masked = maskRequest(request());
    const acceptedAt = new Date("2026-03-02T11:00:00Z");

    const full = unmaskRequest(
      masked,
      CONTACT,
      { requestId: "req_1", tutorId: "tut_1", acceptedAt },
      "tut_1",
    );

    expect(full.visibility).toBe("unmasked");
    expect(full.student.phone).toBe("+91 98100 00000");
    expect(full.acceptedAt).toBe(acceptedAt);
    expect(full.subjectName).toBe("Mathematics");
  });

  it("refuses an acceptance belonging to another tutor", () => {
    const masked = maskRequest(request());

    expect(() =>
      unmaskRequest(
        masked,
        CONTACT,
        { requestId: "req_1", tutorId: "tut_2", acceptedAt: new Date() },
        "tut_1",
      ),
    ).toThrow(MatchError);
  });

  it("refuses an acceptance for a different request", () => {
    const masked = maskRequest(request());

    expect(() =>
      unmaskRequest(
        masked,
        CONTACT,
        { requestId: "req_9", tutorId: "tut_1", acceptedAt: new Date() },
        "tut_1",
      ),
    ).toThrow(MatchError);
  });

  it("does not fall over on a request whose name is blank", () => {
    const masked = maskRequest(request({ student: { ...CONTACT, name: "  " } }));
    expect(masked.studentInitial).toBe("—");
  });
});

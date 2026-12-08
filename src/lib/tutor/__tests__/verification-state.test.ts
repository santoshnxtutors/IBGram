import { describe, expect, it } from "vitest";

import {
  INTRO_MIN_LENGTH,
  MISSING_REASON_FALLBACK,
  REQUIREMENTS,
  REVIEWED_REQUIREMENTS,
  type RequirementKey,
  type ReviewRow,
  type VerificationFacts,
  documentsApproved,
  resolveVerification,
  verificationInputFrom,
} from "../verification-state";

/**
 * The plan names three claims:
 *   - each requirement resolves to the right state
 *   - a rejection carries its reason
 *   - completing all requirements flips the tutor to verified EXACTLY ONCE
 *
 * The third is the one that decides the shape of the code. The flip is a write
 * against a live row and it sends email, so "are they done?" is answered here,
 * once, from the tutor's current verified flag — and the test below replays the
 * verdict to prove the second answer is no.
 */

const everythingProvided = (): Partial<Record<RequirementKey, boolean>> =>
  Object.fromEntries(REQUIREMENTS.map((key) => [key, true]));

/** Every reviewed requirement approved. The rest are self-attested. */
const allApproved = (): ReviewRow[] =>
  REVIEWED_REQUIREMENTS.map((key) => ({ key, status: "approved" }));

const verdictFor = (overrides: {
  reviews?: ReviewRow[];
  provided?: Partial<Record<RequirementKey, boolean>>;
  alreadyVerified?: boolean;
}) =>
  resolveVerification({
    reviews: overrides.reviews ?? [],
    provided: overrides.provided ?? {},
    alreadyVerified: overrides.alreadyVerified ?? false,
  });

const stateOf = (verdict: ReturnType<typeof resolveVerification>, key: RequirementKey) =>
  verdict.requirements.find((r) => r.key === key)!.state;

describe("each requirement resolves to a state", () => {
  it("lists all nine, in display order, and starts them at not-started", () => {
    const verdict = verdictFor({});

    expect(verdict.requirements.map((r) => r.key)).toEqual([...REQUIREMENTS]);
    expect(verdict.requirements.every((r) => r.state === "not-started")).toBe(true);
    expect(verdict.verifiedCount).toBe(0);
    expect(verdict.complete).toBe(false);
  });

  it("marks a supplied document submitted, not verified", () => {
    const verdict = verdictFor({ provided: { "id-front": true } });

    expect(stateOf(verdict, "id-front")).toBe("submitted");
    expect(verdict.requirements.find((r) => r.key === "id-front")!.awaitingReviewer).toBe(true);
  });

  it("verifies a self-attested requirement the moment the tutor supplies it", () => {
    // Nobody reviews a tutor's own choice of subjects; leaving it at
    // "submitted" would park them behind a queue that does not exist.
    const verdict = verdictFor({ provided: { subjects: true, photo: true } });

    expect(stateOf(verdict, "subjects")).toBe("verified");
    expect(stateOf(verdict, "photo")).toBe("verified");
    expect(verdict.verifiedCount).toBe(2);
  });

  it("maps each stored status to its state", () => {
    const cases: Array<[string, string]> = [
      ["pending", "submitted"],
      ["under-review", "under-review"],
      ["approved", "verified"],
      ["rejected", "needs-attention"],
      ["more-needed", "needs-attention"],
    ];

    for (const [status, expected] of cases) {
      const verdict = verdictFor({
        reviews: [{ key: "degree", status, decisionNote: "Blurred." }],
      });
      expect(stateOf(verdict, "degree")).toBe(expected);
    }
  });

  it("reads an unrecognised status as under-review rather than as progress", () => {
    const verdict = verdictFor({ reviews: [{ key: "degree", status: "wat" }] });

    expect(stateOf(verdict, "degree")).toBe("under-review");
    expect(verdict.complete).toBe(false);
  });
});

describe("a rejection carries the reviewer's reason", () => {
  it("surfaces the written reason, verbatim", () => {
    const verdict = verdictFor({
      reviews: [
        {
          key: "id-front",
          status: "rejected",
          decisionNote: "The bottom edge is cut off. Please re-upload the whole card.",
        },
      ],
    });

    const row = verdict.requirements.find((r) => r.key === "id-front")!;
    expect(row.state).toBe("needs-attention");
    expect(row.reason).toBe("The bottom edge is cut off. Please re-upload the whole card.");
    expect(verdict.needsAttention).toEqual(["id-front"]);
    expect(verdict.summary).toContain("needs your attention");
  });

  it("never shows a blank red row when a reviewer left no note", () => {
    const verdict = verdictFor({ reviews: [{ key: "id-back", status: "rejected" }] });

    expect(verdict.requirements.find((r) => r.key === "id-back")!.reason).toBe(
      MISSING_REASON_FALLBACK,
    );
  });

  it("attaches no reason to a requirement that is fine", () => {
    const verdict = verdictFor({ reviews: [{ key: "degree", status: "approved" }] });

    expect(verdict.requirements.find((r) => r.key === "degree")!.reason).toBeNull();
  });

  it("clears the rejection once the tutor re-uploads", () => {
    // Newest row wins. Showing the old rejection to somebody who has already
    // fixed it is the exact silence this screen exists to end.
    const verdict = verdictFor({
      reviews: [
        {
          key: "id-front",
          status: "rejected",
          decisionNote: "Cut off.",
          submittedAt: new Date("2026-03-01T10:00:00Z"),
        },
        {
          key: "id-front",
          status: "pending",
          submittedAt: new Date("2026-03-02T09:00:00Z"),
        },
      ],
    });

    expect(stateOf(verdict, "id-front")).toBe("submitted");
    expect(verdict.needsAttention).toEqual([]);
  });
});

describe("the flip to verified happens exactly once", () => {
  it("asks for the flip when the last requirement lands", () => {
    const verdict = verdictFor({
      reviews: allApproved(),
      provided: everythingProvided(),
      alreadyVerified: false,
    });

    expect(verdict.complete).toBe(true);
    expect(verdict.outstanding).toEqual([]);
    expect(verdict.shouldMarkVerified).toBe(true);
  });

  it("does not ask again once the tutor is verified", () => {
    const input = {
      reviews: allApproved(),
      provided: everythingProvided(),
      alreadyVerified: false,
    };

    const first = resolveVerification(input);
    expect(first.shouldMarkVerified).toBe(true);

    // Exactly what the caller does: writes verified = true, then the page
    // reloads and the same facts are resolved again.
    const second = resolveVerification({ ...input, alreadyVerified: first.shouldMarkVerified });

    expect(second.complete).toBe(true);
    expect(second.shouldMarkVerified).toBe(false);
  });

  it("does not flip while anything is still outstanding", () => {
    const provided = everythingProvided();
    delete provided["bank-details"];

    const verdict = verdictFor({ reviews: allApproved(), provided });

    expect(verdict.complete).toBe(false);
    expect(verdict.shouldMarkVerified).toBe(false);
    expect(verdict.outstanding).toEqual(["bank-details"]);
  });

  it("does not flip when a document is submitted but not yet approved", () => {
    const verdict = verdictFor({
      reviews: allApproved().filter((r) => r.key !== "degree"),
      provided: everythingProvided(),
    });

    expect(stateOf(verdict, "degree")).toBe("submitted");
    expect(verdict.shouldMarkVerified).toBe(false);
    expect(verdict.summary).toContain("with our team");
  });
});

describe("verificationInputFrom: one builder for the tutor's checklist and the admin's decision", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 10, n));
  const facts = (overrides: Partial<VerificationFacts> = {}): VerificationFacts => ({
    tutor: {
      avatarUrl: "/avatars/priya.png",
      bio: "x".repeat(INTRO_MIN_LENGTH),
      about: null,
      approved: true,
      verified: false,
      profile: { metadata: { qualifications: [{ title: "MSc Physics" }] } },
    },
    documents: [
      { kind: "id-front", status: "approved", decisionNote: null, createdAt: day(1) },
      { kind: "id-back", status: "approved", decisionNote: null, createdAt: day(1) },
      { kind: "degree", status: "approved", decisionNote: null, createdAt: day(2) },
    ],
    subjectCount: 2,
    availabilityCount: 5,
    hasBankAccount: true,
    ...overrides,
  });

  it("reads a fully supplied, fully approved tutor as complete, and flips once", () => {
    const first = resolveVerification(verificationInputFrom(facts()));
    expect(first.complete).toBe(true);
    expect(first.shouldMarkVerified).toBe(true);

    const replay = resolveVerification(
      verificationInputFrom(facts({ tutor: { ...facts().tutor, verified: true } })),
    );
    expect(replay.shouldMarkVerified).toBe(false);
  });

  it("does NOT read one approved document as verified (the bug this replaced)", () => {
    const input = verificationInputFrom(
      facts({ documents: [{ kind: "degree", status: "approved", decisionNote: null, createdAt: day(2) }] }),
    );
    const verdict = resolveVerification(input);
    expect(verdict.complete).toBe(false);
    expect(verdict.outstanding).toEqual(["id-front", "id-back"]);
    expect(documentsApproved(input)).toBe(false);
  });

  it("holds qualification details at submitted until the profile is approved", () => {
    const tutor = { ...facts().tutor, approved: false };
    const verdict = resolveVerification(verificationInputFrom(facts({ tutor })));
    expect(stateOf(verdict, "qualifications")).toBe("submitted");
    expect(verdict.shouldMarkVerified).toBe(false);
  });

  it("counts a short introduction, no bank account and an address scan as not done", () => {
    const tutor = { ...facts().tutor, bio: "  Hi.  " };
    const input = verificationInputFrom(
      facts({
        tutor,
        hasBankAccount: false,
        documents: [...facts().documents, { kind: "address", status: "approved", decisionNote: null, createdAt: day(3) }],
      }),
    );
    expect(input.reviews.map((r) => r.key)).not.toContain("address");
    expect(resolveVerification(input).outstanding).toEqual(["intro", "bank-details"]);
  });

  it("publishes on the newest document of each kind: a pending re-upload holds it back", () => {
    expect(documentsApproved(verificationInputFrom(facts()))).toBe(true);
    const reupload = verificationInputFrom(
      facts({ documents: [...facts().documents, { kind: "id-front", status: "pending", decisionNote: null, createdAt: day(9) }] }),
    );
    expect(documentsApproved(reupload)).toBe(false);
  });
});

import { describe, expect, it, vi } from "vitest";

// Pure planners only; nothing here may touch the database.
vi.mock("../../../lib/prisma", () => ({ prisma: {} }));

const { planLocations, planSubjects, shownLevel } = await import("../tutor-profile.service");

/**
 * A tutor's save used to delete every subject and location row and recreate
 * them from the form: subject levels (written by onboarding, shown on the
 * public profile) and the operator's primary location were wiped every time.
 * These pin the merge that replaced it.
 */

const physicsHL = { id: "s1", subjectName: "Physics", curriculum: "IB", level: "HL", priority: 0 };
const physicsSL = { id: "s2", subjectName: "Physics", curriculum: "IB", level: "SL", priority: 0 };
const chemistry = { id: "s3", subjectName: "Chemistry", curriculum: "IB", level: null, priority: 1 };

describe("planSubjects", () => {
  it("keeps a listed subject's rows, and their levels, when no level is sent", () => {
    const plan = planSubjects([physicsHL, physicsSL], [{ subjectName: "Physics", curriculum: "IB", priority: 0 }], {});
    expect(plan).toEqual({ drop: [], reorder: [], create: [] });
  });

  it("keeps them when the level sent is the one that was shown", () => {
    expect(shownLevel([physicsHL, physicsSL])).toBe("HL, SL");
    const plan = planSubjects(
      [physicsHL, physicsSL],
      [{ subjectName: "Physics", curriculum: "IB", priority: 0 }],
      { "IB:Physics": "HL, SL" },
    );
    expect(plan.drop).toEqual([]);
    expect(plan.create).toEqual([]);
  });

  it("rewrites only the subject whose level the tutor changed", () => {
    const plan = planSubjects(
      [physicsHL, chemistry],
      [
        { subjectName: "Physics", curriculum: "IB", priority: 0 },
        { subjectName: "Chemistry", curriculum: "IB", priority: 1 },
      ],
      { "IB:Physics": "HL", "IB:Chemistry": "SL" },
    );
    expect(plan.drop).toEqual(["s3"]);
    expect(plan.create).toEqual([{ subjectName: "Chemistry", curriculum: "IB", priority: 1, level: "SL" }]);
  });

  it("drops only subjects no longer listed, reorders the rest, and adds new ones with their level", () => {
    const plan = planSubjects(
      [physicsHL, chemistry],
      [
        { subjectName: "Biology", curriculum: "IB", priority: 0 },
        { subjectName: "physics", curriculum: "IB", priority: 1 },
      ],
      { "IB:Biology": "SL" },
    );
    expect(plan.drop).toEqual(["s3"]);
    expect(plan.reorder).toEqual([{ id: "s1", priority: 1 }]);
    expect(plan.create).toEqual([{ subjectName: "Biology", curriculum: "IB", priority: 0, level: "SL" }]);
  });
});

const gurgaonPrimary = {
  id: "l1",
  citySlug: "gurugram",
  areaSlug: "dlf-phase-5",
  sectorSlug: null,
  societySlug: null,
  isPrimary: true,
};
const gurgaonSector = { id: "l2", citySlug: "gurugram", areaSlug: null, sectorSlug: "sector-54", societySlug: null, isPrimary: false };
const delhiByOperator = { id: "l3", citySlug: "delhi", areaSlug: "saket", sectorSlug: null, societySlug: null, isPrimary: false };

describe("planLocations", () => {
  it("keeps listed places (and the primary flag), drops unlisted ones, never touches other cities", () => {
    const wanted = [
      { citySlug: "gurugram", areaSlug: "dlf-phase-5", priority: 0 },
      { citySlug: "gurugram", areaSlug: "golf-course-road", priority: 1 },
    ];
    const plan = planLocations([gurgaonPrimary, gurgaonSector, delhiByOperator], wanted, new Set(["gurugram"]));

    expect(plan.keep).toEqual([{ id: "l1", want: wanted[0], promote: false }]);
    expect(plan.drop).toEqual(["l2"]);
    expect(plan.create).toEqual([{ ...wanted[1], isPrimary: false }]);
  });

  it("hands the primary flag to the first new place when the tutor moves city", () => {
    const wanted = [{ citySlug: "mumbai", areaSlug: "bandra", priority: 0 }];
    const plan = planLocations([gurgaonPrimary, delhiByOperator], wanted, new Set(["mumbai", "gurugram"]));

    expect(plan.drop).toEqual(["l1"]);
    expect(plan.create).toEqual([{ ...wanted[0], isPrimary: true }]);
    // The operator's Delhi row is out of scope: kept, and not made primary.
    expect(plan.drop).not.toContain("l3");
  });

  it("does not invent a primary for a tutor who never had one", () => {
    const plan = planLocations(
      [{ ...gurgaonPrimary, isPrimary: false }],
      [{ citySlug: "gurugram", areaSlug: "sohna-road", priority: 0 }],
      new Set(["gurugram"]),
    );
    expect(plan.create[0]!.isPrimary).toBe(false);
  });
});

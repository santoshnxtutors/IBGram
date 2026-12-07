// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

/**
 * The tutor editor is prefilled from getTutors, and every save posts the
 * "Primary city" it was given. Reading locations[0] out of rows that all have
 * priority 0 prefilled the tie winner, so a save undid the city picked in the
 * Primary city panel.
 */

const location = (id: string, cityName: string, isPrimary: boolean, notes: string | null) => ({
  id,
  isPrimary,
  priority: 0,
  cityName,
  areaName: null,
  sectorName: null,
  societyName: null,
  nearbySchoolName: null,
  notes,
  homeTutoringAvailable: false,
  onlineTutoringAvailable: true,
  hybridTutoringAvailable: false,
});

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findMany: async () => [
        {
          id: "t-1",
          slug: "asha",
          displayName: "Asha",
          avatarUrl: null,
          headline: null,
          bio: null,
          about: null,
          faqs: [],
          status: "active",
          verified: false,
          rating: null,
          reviewCount: 0,
          experienceYears: null,
          hourlyRate: null,
          currency: "INR",
          updatedAt: new Date("2026-11-01T00:00:00Z"),
          profile: null,
          subjects: [],
          curriculums: [],
          // The order the database happened to return the tie in.
          locations: [location("loc-a", "Gurugram", false, null), location("loc-b", "Mumbai", true, "Bandra West only")],
        },
      ],
    },
  },
}));

const { getTutors } = await import("../admin-data");

describe("getTutors", () => {
  it("prefills the primary city from the flagged row, not the first one returned", async () => {
    const [tutor] = await getTutors();
    expect(tutor).toMatchObject({ slug: "asha", primaryCity: "Mumbai", travelNotes: "Bandra West only" });
  });
});

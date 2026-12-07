import { describe, expect, it } from "vitest";

import { mapPrismaToTutor } from "../public-tutors";

/**
 * "By default the city is Gurgaon and from admin it is not changing."
 *
 * ## What was actually wrong
 *
 * The public profile took its city from `row.locations[0]`, and the query
 * ordered locations by `priority` alone. `priority` defaults to **0 on every
 * row**, so any tutor with more than one location was a TIE — and Postgres is
 * free to return tied rows in whatever order it likes, including a different
 * order on the next query.
 *
 * Two symptoms followed from the one cause, which is why it was confusing:
 *
 *   1. **The city could change between page loads**, with nobody touching
 *      anything. Whichever row the planner happened to return first won.
 *   2. **Editing the city in the admin appeared to do nothing**, because the
 *      operator edited one row and the page read a different one. The fix
 *      "worked" if you reloaded enough times, which made it look like a cache.
 *
 * The fix is an explicit `isPrimary` flag — exactly one true row per tutor,
 * enforced by a partial unique index — because "which of these is the real
 * city" is a question a human knows the answer to and a sort cannot infer.
 *
 * These tests run against `mapPrismaToTutor` directly, with no database, so
 * they pin the RESOLUTION RULE rather than the query. Both halves matter: the
 * query orders `isPrimary` first, and the mapper picks it by name.
 */

/** The minimum shape `mapPrismaToTutor` needs. */
function tutorRow(locations: Array<{ cityName: string; citySlug: string; isPrimary?: boolean }>) {
  return {
    id: "t1",
    slug: "a-tutor",
    displayName: "A Tutor",
    headline: null,
    bio: null,
    about: null,
    experienceYears: 5,
    rating: 4.8,
    reviewCount: 12,
    hourlyRate: null,
    currency: "INR",
    avatarUrl: null,
    verified: true,
    approved: true,
    status: "active",
    faqs: [],
    email: null,
    phone: null,
    userId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    _count: { reviews: 12 },
    profile: null,
    subjects: [],
    curriculums: [],
    locations: locations.map((loc) => ({
      cityName: loc.cityName,
      citySlug: loc.citySlug,
      areaName: null,
      areaSlug: null,
      sectorName: null,
      sectorSlug: null,
      societyName: null,
      societySlug: null,
      nearbySchoolName: null,
      nearbySchoolSlug: null,
      homeTutoringAvailable: false,
      onlineTutoringAvailable: true,
      hybridTutoringAvailable: false,
      serviceRadiusKm: null,
      notes: null,
      isPrimary: loc.isPrimary ?? false,
    })),
  } as unknown as Parameters<typeof mapPrismaToTutor>[0];
}

describe("the tutor's primary city", () => {
  it("is the row an operator marked primary, not the first one", () => {
    /**
     * THE regression. Gurugram is first in the array — exactly as a tied
     * `ORDER BY priority` would return it — and Mumbai is the one the
     * operator chose. Before the fix this returned Gurugram and the operator
     * had no way to change it.
     */
    const tutor = mapPrismaToTutor(
      tutorRow([
        { cityName: "Gurugram", citySlug: "gurugram" },
        { cityName: "Mumbai", citySlug: "mumbai", isPrimary: true },
      ]),
    );

    expect(tutor.primaryCity).toBe("Mumbai");
    expect(tutor.primaryCitySlug).toBe("mumbai");
  });

  it("does not depend on array order at all", () => {
    // The same two locations, the other way round. A rule that is sensitive
    // to order is the bug wearing a different hat.
    const flipped = mapPrismaToTutor(
      tutorRow([
        { cityName: "Mumbai", citySlug: "mumbai", isPrimary: true },
        { cityName: "Gurugram", citySlug: "gurugram" },
      ]),
    );
    expect(flipped.primaryCity).toBe("Mumbai");
  });

  it("falls back to the first row for a tutor created before the flag existed", () => {
    /**
     * The migration backfills every existing tutor, so this is belt and
     * braces — but a tutor whose rows all say `false` must still render a
     * city rather than an empty string, because an empty primary city drops
     * them out of every city listing on the site.
     */
    const legacy = mapPrismaToTutor(
      tutorRow([
        { cityName: "Gurugram", citySlug: "gurugram" },
        { cityName: "Mumbai", citySlug: "mumbai" },
      ]),
    );
    expect(legacy.primaryCity).toBe("Gurugram");
  });

  it("is empty, not invented, for a tutor with no locations at all", () => {
    // An online-only tutor has no city. Inventing one would put them in a
    // city listing they never asked to be in.
    const online = mapPrismaToTutor(tutorRow([]));
    expect(online.primaryCity).toBe("");
    expect(online.primaryCitySlug).toBe("");
  });

  it("still lists every city the tutor covers, primary or not", () => {
    // Changing which is PRIMARY must not remove the other from availability —
    // that would silently stop them appearing on the other city's page.
    const tutor = mapPrismaToTutor(
      tutorRow([
        { cityName: "Gurugram", citySlug: "gurugram" },
        { cityName: "Mumbai", citySlug: "mumbai", isPrimary: true },
      ]),
    );
    expect(tutor.availableCities).toEqual(expect.arrayContaining(["Gurugram", "Mumbai"]));
    expect(tutor.availableCitySlugs).toEqual(expect.arrayContaining(["gurugram", "mumbai"]));
  });
});

describe("the query that feeds it", () => {
  it("orders isPrimary first, then deterministically", async () => {
    /**
     * The mapper above picks by name, so it is correct whatever order it is
     * handed. The QUERY still has to order deterministically, because other
     * callers do read `locations[0]` — and because two queries returning the
     * same rows in different orders is the thing that made this bug look
     * like a caching problem.
     *
     * Read from source: asserting the ordering through a live query would
     * need a database and would pass by luck on a two-row table.
     */
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const source = readFileSync(path.join(__dirname, "..", "public-tutors.ts"), "utf8");

    const orderBlock = /locations:\s*\{[\s\S]*?orderBy:\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? "";

    expect(orderBlock, "locations are no longer ordered by isPrimary first").toMatch(
      /isPrimary["']?\s*:\s*["']desc["']/,
    );
    // `id` last is what makes it total rather than merely better.
    expect(orderBlock, "the ordering can still tie").toMatch(/id["']?\s*:\s*["']asc["']/);
  });
});

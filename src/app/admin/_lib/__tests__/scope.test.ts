import { describe, expect, it } from "vitest";

import { activeScopes, isScopeActive, isUnscoped, isWithinScope, scopeFilter, type ScopeRef } from "../scope";

const GURGAON: ScopeRef = {
  kind: "city",
  refId: "gurgaon",
  ancestors: [{ kind: "state", refId: "haryana" }, { kind: "country", refId: "in" }],
};
const DLF3: ScopeRef = {
  kind: "area",
  refId: "dlf-phase-3",
  ancestors: [
    { kind: "city", refId: "gurgaon" },
    { kind: "state", refId: "haryana" },
    { kind: "country", refId: "in" },
  ],
};
const MUMBAI: ScopeRef = {
  kind: "city",
  refId: "mumbai",
  ancestors: [{ kind: "state", refId: "maharashtra" }, { kind: "country", refId: "in" }],
};

describe("isScopeActive", () => {
  const now = new Date("2026-11-09T12:00:00Z");

  it("is active with no dates", () => {
    expect(isScopeActive({ kind: "city", refId: "x" }, now)).toBe(true);
  });

  it("is inactive before it starts", () => {
    expect(isScopeActive({ kind: "city", refId: "x", startedAt: "2026-12-01T00:00:00Z" }, now)).toBe(false);
  });

  it("is inactive once it has ended", () => {
    expect(isScopeActive({ kind: "city", refId: "x", endedAt: "2026-11-01T00:00:00Z" }, now)).toBe(false);
  });

  it("is inactive exactly at its end instant", () => {
    expect(isScopeActive({ kind: "city", refId: "x", endedAt: "2026-11-09T12:00:00Z" }, now)).toBe(false);
  });

  it("is active inside its window", () => {
    expect(
      isScopeActive({ kind: "city", refId: "x", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-12-01T00:00:00Z" }, now),
    ).toBe(true);
  });
});

describe("isWithinScope", () => {
  it("allows everything when the person has no scope rows", () => {
    expect(isWithinScope([], GURGAON)).toBe(true);
    expect(isWithinScope([], MUMBAI)).toBe(true);
    expect(isWithinScope([], null)).toBe(true);
  });

  it("allows an exact match", () => {
    expect(isWithinScope([{ kind: "city", refId: "gurgaon" }], GURGAON)).toBe(true);
  });

  it("refuses a different city", () => {
    expect(isWithinScope([{ kind: "city", refId: "gurgaon" }], MUMBAI)).toBe(false);
  });

  it("lets a city scope reach an area inside it", () => {
    expect(isWithinScope([{ kind: "city", refId: "gurgaon" }], DLF3)).toBe(true);
  });

  /** The direction that must NOT work, or an area lead sees the whole city. */
  it("does not let an area scope reach the city above it", () => {
    expect(isWithinScope([{ kind: "area", refId: "dlf-phase-3" }], GURGAON)).toBe(false);
  });

  it("lets a country scope reach a city inside it", () => {
    expect(isWithinScope([{ kind: "country", refId: "in" }], MUMBAI)).toBe(true);
  });

  /** A scoped person must not get a surface that has no place attached. */
  it("refuses an unscoped target when the person is scoped", () => {
    expect(isWithinScope([{ kind: "city", refId: "gurgaon" }], null)).toBe(false);
    expect(isWithinScope([{ kind: "city", refId: "gurgaon" }], undefined)).toBe(false);
  });

  it("ignores an expired scope row", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    expect(
      isWithinScope([{ kind: "city", refId: "gurgaon", endedAt: "2026-10-01T00:00:00Z" }], GURGAON, now),
    ).toBe(false);
  });

  /** All rows expired must NOT silently become "unscoped = allowed anywhere". */
  it("refuses when every scope row has expired", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const expired = [{ kind: "city", refId: "gurgaon", endedAt: "2026-10-01T00:00:00Z" }];
    expect(isWithinScope(expired, MUMBAI, now)).toBe(false);
  });

  it("matches kind as well as id, so a city and an area id cannot collide", () => {
    expect(isWithinScope([{ kind: "area", refId: "gurgaon" }], GURGAON)).toBe(false);
  });

  it("allows any of several scopes", () => {
    const scopes = [{ kind: "city", refId: "gurgaon" }, { kind: "city", refId: "mumbai" }];
    expect(isWithinScope(scopes, GURGAON)).toBe(true);
    expect(isWithinScope(scopes, MUMBAI)).toBe(true);
    expect(isWithinScope(scopes, { kind: "city", refId: "dubai" })).toBe(false);
  });
});

describe("scopeFilter", () => {
  it("groups active scopes by kind", () => {
    expect(
      scopeFilter([
        { kind: "city", refId: "gurgaon" },
        { kind: "city", refId: "mumbai" },
        { kind: "team", refId: "t1" },
      ]),
    ).toEqual({ city: ["gurgaon", "mumbai"], team: ["t1"] });
  });

  it("drops expired rows and unknown kinds", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    expect(
      scopeFilter(
        [
          { kind: "city", refId: "gurgaon", endedAt: "2026-01-01T00:00:00Z" },
          { kind: "planet", refId: "mars" },
          { kind: "city", refId: "mumbai" },
        ],
        now,
      ),
    ).toEqual({ city: ["mumbai"] });
  });

  it("is empty for an unscoped person", () => {
    expect(scopeFilter([])).toEqual({});
  });
});

describe("isUnscoped / activeScopes", () => {
  it("treats no rows as unscoped", () => {
    expect(isUnscoped([])).toBe(true);
  });

  it("treats all-expired rows as scoped, NOT unscoped", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const expired = [{ kind: "city", refId: "gurgaon", endedAt: "2026-01-01T00:00:00Z" }];
    expect(activeScopes(expired, now)).toEqual([]);
    // The bug this guards: collapsing "all expired" into "unscoped" promoted a
    // lapsed city lead to every city in the country.
    expect(isUnscoped(expired, now)).toBe(false);
  });
});

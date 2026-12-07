/**
 * The primary-city rules, asserted.
 *
 * Each case here is one half of the "city is stuck on Gurgaon" bug: a read
 * that was a tie, a flip that would trip the partial unique index, and a
 * rebuild that threw the operator's choice away.
 */
import { describe, expect, it } from "vitest";

import {
  markPrimaryRow,
  pickPrimaryLocation,
  placeKey,
  planPrimaryFlip,
} from "../admin-tutor-location-fields";

describe("pickPrimaryLocation", () => {
  it("prefers the flagged row over a lower priority", () => {
    const rows = [
      { id: "b", isPrimary: false, priority: 0 },
      { id: "a", isPrimary: true, priority: 9 },
    ];
    expect(pickPrimaryLocation(rows)?.id).toBe("a");
  });

  it("is deterministic when nothing is flagged and every priority ties", () => {
    const rows = [
      { id: "z", isPrimary: false, priority: 0 },
      { id: "m", isPrimary: false, priority: 0 },
      { id: "a", isPrimary: false, priority: 0 },
    ];
    // The tie Postgres used to break at random.
    expect(pickPrimaryLocation(rows)?.id).toBe("a");
    expect(pickPrimaryLocation([...rows].reverse())?.id).toBe("a");
  });

  it("has no answer for a tutor with no locations", () => {
    expect(pickPrimaryLocation([])).toBeNull();
  });
});

describe("planPrimaryFlip", () => {
  it("clears the old primary before setting the new one", () => {
    const rows = [
      { id: "old", isPrimary: true },
      { id: "new", isPrimary: false },
    ];
    expect(planPrimaryFlip(rows, "new")).toEqual({ clear: ["old"], set: "new" });
  });

  it("clears every stale flag, not just the first", () => {
    const rows = [
      { id: "one", isPrimary: true },
      { id: "two", isPrimary: true },
      { id: "three", isPrimary: false },
    ];
    expect(planPrimaryFlip(rows, "three")).toEqual({ clear: ["one", "two"], set: "three" });
  });

  it("is idempotent for the row that is already primary", () => {
    const rows = [{ id: "one", isPrimary: true }];
    expect(planPrimaryFlip(rows, "one")).toEqual({ clear: [], set: "one" });
  });

  it("refuses a row that does not belong to this tutor", () => {
    expect(planPrimaryFlip([{ id: "one", isPrimary: true }], "somebody-else")).toBeNull();
  });
});

describe("markPrimaryRow", () => {
  const rows = [
    { citySlug: "gurugram", areaSlug: "dlf-phase-1" },
    { citySlug: "gurugram", sectorSlug: "sector-56" },
  ];

  it("keeps the operator's place primary across a rebuild", () => {
    const stamped = markPrimaryRow(rows, placeKey(rows[1]));
    expect(stamped.map((row) => row.isPrimary)).toEqual([false, true]);
  });

  it("falls back to the first row when that place is gone", () => {
    const stamped = markPrimaryRow(rows, placeKey({ citySlug: "mumbai" }));
    expect(stamped.map((row) => row.isPrimary)).toEqual([true, false]);
  });

  it("always marks exactly one row", () => {
    for (const key of [null, placeKey(rows[0]), "nonsense"]) {
      expect(markPrimaryRow(rows, key).filter((row) => row.isPrimary)).toHaveLength(1);
    }
    expect(markPrimaryRow([], null)).toEqual([]);
  });

  it("tells two places in the same city apart", () => {
    expect(placeKey({ citySlug: "gurugram", areaSlug: "dlf-phase-1" })).not.toBe(
      placeKey({ citySlug: "gurugram", areaSlug: "sushant-lok" }),
    );
  });
});

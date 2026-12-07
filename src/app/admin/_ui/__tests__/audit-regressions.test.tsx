/**
 * Regressions found by an adversarial code review of Phase 0, after lint,
 * typecheck and 162 behaviour tests were all green. Each test here reproduces
 * a defect that shipped.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BandStrip, PersonChip, Timestamp, TrackMeter, formatMoney, formatRelative } from "../marks";
import { clampPage, offsetFor, pageCount, pageWindow, parseSort, rangeLabel, MAX_OFFSET } from "../ledger-state";

describe("crash guards", () => {
  it("Money survives a currency Intl rejects, instead of taking the page down", () => {
    // A Payment row with currency "" or "Rs" threw RangeError out of render.
    expect(() => formatMoney(1234.5, "")).not.toThrow();
    expect(() => formatMoney(1234.5, "Rs")).not.toThrow();
    expect(formatMoney(1234.5, "Rs")).toContain("1,234.50");
    expect(formatMoney(1234.5, "INR")).toBe("₹1,234.50");
  });

  it("PersonChip survives a null name", () => {
    // @ts-expect-error — the prop is typed string, the data is nullable.
    expect(() => render(<PersonChip name={null} />)).not.toThrow();
  });

  it("BandStrip shows a NaN band as the worst case, not the best", () => {
    render(<BandStrip band={NaN} />);
    // NaN <= 2 and NaN <= 4 are both false, so this used to render green.
    expect(screen.getByRole("img", { name: "band 0 of 7" })).toBeInTheDocument();
  });

  it("TrackMeter never emits NaN%", () => {
    render(<TrackMeter value={NaN} />);
    expect(screen.getByRole("img", { name: "0%" })).toBeInTheDocument();
  });

  it("Timestamp renders the epoch rather than treating 0 as missing", () => {
    render(<Timestamp value={0} />);
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("formatRelative never prints 12mo", () => {
    const now = new Date("2026-11-08T00:00:00Z");
    expect(formatRelative(new Date("2025-11-14T00:00:00Z"), now)).toBe("11mo ago");
  });
});

describe("sort key is an allow-list, not a pass-through", () => {
  it("rejects an arbitrary key when no allow-list is given", () => {
    // This reached `orderBy: { [key]: dir }` verbatim from the URL.
    expect(parseSort({ sort: "passwordHash" })).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "name" })).toEqual({ key: null, direction: "asc" });
  });

  it("accepts only a named column", () => {
    expect(parseSort({ sort: "name" }, ["name"])).toEqual({ key: "name", direction: "asc" });
    expect(parseSort({ sort: "secret" }, ["name"])).toEqual({ key: null, direction: "asc" });
  });
});

describe("pagination bounds", () => {
  it("clamps a page past the end instead of showing an empty table", () => {
    expect(clampPage({ page: 50, pageSize: 50 }, 412)).toEqual({ page: 9, pageSize: 50 });
    expect(clampPage({ page: 0, pageSize: 50 }, 412)).toEqual({ page: 1, pageSize: 50 });
    expect(clampPage({ page: 3, pageSize: 50 }, 0)).toEqual({ page: 1, pageSize: 50 });
  });

  it("bounds the offset so Prisma never sees an i32 overflow", () => {
    expect(offsetFor({ page: 99_999_999_999, pageSize: 50 })).toBe(MAX_OFFSET);
    expect(offsetFor({ page: 2, pageSize: 50 })).toBe(50);
  });

  it("treats a NaN total as empty rather than rendering NaN to the user", () => {
    expect(pageCount(NaN, 50)).toBe(1);
    expect(rangeLabel(NaN, { page: 1, pageSize: 50 })).toBe("No rows");
    expect(pageWindow(1, NaN)).toEqual([1]);
  });
});

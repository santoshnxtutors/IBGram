import { describe, expect, it } from "vitest";

import { diffOf, exportNeedsApproval, EXPORT_APPROVAL_THRESHOLD } from "../audit";

describe("diffOf", () => {
  it("reports only the fields that changed", () => {
    const diff = diffOf(
      { status: "pending", amount: 4800, note: "same" },
      { status: "paid", amount: 4800, note: "same" },
    );
    expect(diff).toEqual({ before: { status: "pending" }, after: { status: "paid" } });
  });

  it("includes a field that was added", () => {
    const diff = diffOf({ a: 1 }, { a: 1, b: 2 });
    expect(diff).toEqual({ before: { b: undefined }, after: { b: 2 } });
  });

  it("includes a field that was removed", () => {
    const diff = diffOf({ a: 1, b: 2 }, { a: 1 });
    expect(diff).toEqual({ before: { b: 2 }, after: { b: undefined } });
  });

  it("is null when nothing changed, so a no-op audit row is not noise", () => {
    expect(diffOf({ a: 1 }, { a: 1 })).toBeNull();
  });

  it("is null when either side is not a plain object", () => {
    expect(diffOf(null, { a: 1 })).toBeNull();
    expect(diffOf({ a: 1 }, undefined)).toBeNull();
    expect(diffOf([1], [2])).toBeNull();
    expect(diffOf("a", "b")).toBeNull();
  });

  it("detects a nested change", () => {
    const diff = diffOf({ meta: { x: 1 } }, { meta: { x: 2 } });
    expect(diff?.after).toEqual({ meta: { x: 2 } });
  });
});

describe("export approval", () => {
  it("waves through a small anonymous export", () => {
    expect(exportNeedsApproval(100, false)).toBe(false);
    expect(exportNeedsApproval(EXPORT_APPROVAL_THRESHOLD, false)).toBe(false);
  });

  it("requires approval above the row threshold", () => {
    expect(exportNeedsApproval(EXPORT_APPROVAL_THRESHOLD + 1, false)).toBe(true);
  });

  it("requires approval for ANY export containing personal data", () => {
    expect(exportNeedsApproval(1, true)).toBe(true);
    expect(exportNeedsApproval(0, true)).toBe(true);
  });
});

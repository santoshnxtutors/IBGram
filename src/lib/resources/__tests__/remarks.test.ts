import { describe, expect, it } from "vitest";

import { cleanRemark, EMPTY, inView, isEmpty, NOTE_MAX, nowDone, type RemarkItem, topReason } from "../remarks";

const item = (extra: Partial<RemarkItem> = {}): RemarkItem => ({ ref: "q", topic: "a/b", title: "B", detail: "Question bank", at: "2026-12-20T10:00:00.000Z", feel: null, whys: [], note: null, highlights: [], ...extra });

describe("a remark", () => {
  it("keeps only what it knows, in one order, with a short note", () => {
    expect(cleanRemark({ feel: "ok", whys: ["slow", "start", "start", "hack"], note: `  check   signs ${"x".repeat(400)}` })).toEqual({ feel: "ok", whys: ["start", "slow"], note: `check signs ${"x".repeat(NOTE_MAX - 12)}`, highlights: [] });
    expect(cleanRemark({ note: "   " })).toEqual(EMPTY);
    expect(isEmpty(cleanRemark({})!)).toBe(true);
    for (const bad of [null, "ok", { feel: "great" }, { feel: 3 }]) expect(cleanRemark(bad)).toBeNull();
  });

  it("sorts into views: felt OK but lost marks stands on its own, and a promise kept is no longer waiting", () => {
    expect(inView(item({ feel: "ok", best: 3, max: 5 }), "sure")).toBe(true);
    expect(inView(item({ feel: "ok", best: 5, max: 5 }), "sure")).toBe(false);
    expect(inView(item({ feel: "ok" }), "sure")).toBe(false);
    const later = item({ feel: "later", triedAt: "2026-12-19T10:00:00.000Z" });
    expect([nowDone(later), inView(later, "later")]).toEqual([false, true]);
    const done = { ...later, triedAt: "2026-12-21T10:00:00.000Z" };
    expect([nowDone(done), inView(done, "later")]).toEqual([true, false]);
    expect(inView(item({ note: "signs" }), "note")).toBe(true);
  });

  it("names the reason ticked most only once it is a pattern", () => {
    expect(topReason([])).toBeNull();
    expect(topReason([{ whys: ["slip"] }, { whys: ["slip"] }, { whys: ["exam"] }, { whys: ["exam"] }, { whys: ["exam"] }])).toBeNull();
    expect(topReason([{ whys: ["slip"] }, { whys: ["slip", "slow"] }, { whys: ["slip"] }])).toEqual({ why: "slip", count: 3 });
  });
});

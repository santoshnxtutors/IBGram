import { describe, expect, it } from "vitest";

import { isPattern } from "../patterns";
import { suggestPattern, type SyncQuestion, syncReport } from "../room-sync";

const q = (code: string, topic: string, pattern: string | null, text = "Find x."): SyncQuestion => ({ code, topic, pattern, text });
const rooms = [{ topic: "a/one", index: [{ id: "best", pattern: ["m-optimise"] }, { id: "idea" }] }];

describe("room sync", () => {
  it("links a tagged question to the part that teaches its type, and lists what cannot be linked", () => {
    const r = syncReport([q("1", "a/one", "m-optimise"), q("2", "a/one", "m-proof"), q("3", "a/one", null, "Show that x = 2."), q("4", "a/two", "m-proof")], rooms, "m");
    expect([r.total, r.linked]).toEqual([4, 1]);
    expect(r.untagged).toEqual([{ code: "3", topic: "a/one", suggest: "m-show-that" }]);
    expect(r.next.map((n) => [n.topic, n.pattern, n.waiting])).toEqual([["a/one", "m-proof", 1], ["a/two", null, 1]]);
  });

  it("puts the part that opens most questions for its writing first", () => {
    const many = Array.from({ length: 70 }, (_, i) => q(`n${i}`, "a/two", "m-proof"));
    const r = syncReport([...many, q("p", "a/one", "m-proof"), ...["x", "y", "z"].map((c) => q(c, "a/one", "m-finance"))], rooms, "m");
    expect(r.next.map((n) => [n.pattern, n.value])).toEqual([["m-finance", 3], [null, 2], ["m-proof", 1]]);
  });

  it("suggests only types that exist, for each programme", () => {
    for (const text of ["Show that", "Prove that", "Find the mistake", "Max claims", "Find a general rule", "Comment on the model", "Which model fits", "the greatest area", "Hence find", "Explain why"])
      for (const course of ["m", "d"] as const) {
        const id = suggestPattern(text, course);
        if (id) expect([id.startsWith(`${course}-`), isPattern(id)]).toEqual([true, true]);
      }
    expect(suggestPattern("Find x.", "m")).toBeNull();
  });
});

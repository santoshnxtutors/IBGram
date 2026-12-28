import { describe, expect, it } from "vitest";

import { openSections, placesOf, type Room, type RoomSection } from "../room";
import { cleanWriting, isBlank, placeKey, WRITING_MAX } from "../writing";

describe("what a student writes in a room", () => {
  it("keeps lines and spaces, cuts what is too long, and refuses what is not writing", () => {
    expect(cleanWriting({ text: "x = 2\r\n  so  y = 4", said: "partly" })).toEqual({ text: "x = 2\n  so  y = 4", said: "partly" });
    expect(cleanWriting({ text: "a\u0000b" })).toEqual({ text: "ab", said: null });
    expect(cleanWriting({ text: " \n " })).toEqual({ text: "", said: null });
    expect(cleanWriting({ text: "a".repeat(WRITING_MAX + 5) })?.text).toHaveLength(WRITING_MAX);
    for (const bad of [null, "words", {}, { text: 3 }, { text: "a", said: "great" }, { text: "a".repeat(WRITING_MAX * 2 + 1) }]) expect(cleanWriting(bad)).toBeNull();
  });

  it("is blank only with no words and nothing said", () => {
    expect(isBlank({ text: "", said: null })).toBe(true);
    expect(isBlank({ text: "", said: "not" })).toBe(false);
    expect(placeKey("algebra/surds", "recall", "0")).toBe("algebra/surds#recall/0");
  });

  it("has a place for each question, each missing step and one note", () => {
    const places = (s: object) => placesOf({ id: "s", title: "S", ...s } as RoomSection);
    expect(places({ kind: "idea", text: "T" })).toEqual({ note: null });
    expect(places({ kind: "recall", items: [{ q: "Why?", a: "So." }, { q: "How?", a: "Thus." }] })).toEqual({ note: null, 0: "Why?", 1: "How?" });
    expect(places({ kind: "mistakes", items: [{ wrong: "$2+2=5$", fix: "Four" }] })).toEqual({ note: null, 0: "$2+2=5$" });
    expect(places({ kind: "try", stem: "Try\n\n```diagram\n{}\n```", tries: [], now: "" })).toEqual({ note: null, try: "Try" });
    expect(Object.keys(places({ kind: "finish", stem: "Solve", steps: [{ do: "a" }, { do: "b", blank: true }, { do: "c", blank: true }] }))).toEqual(["note", "step-1", "step-2"]);
    expect(places({ kind: "compare", stem: "Solve", ways: [], which: "" }).which).toContain("Which way would you choose here");
  });

  it("opens only the sections this learner may read", () => {
    const room = { title: "R", minutes: 1, big: "B", sections: ["a", "b", "c", "d"].map((id) => ({ id, title: id, kind: "idea", text: "T", extended: id === "b" })) } as Room;
    const ids = (extended: boolean, trial: boolean) => openSections(room, { extended, trial }).shown.map((s) => s.id).join("");
    expect([ids(true, false), ids(false, false), ids(true, true), ids(false, true)]).toEqual(["abcd", "acd", "ab", "ac"]);
    expect(openSections(room, { extended: false, trial: true }).more).toBe(1);
  });
});

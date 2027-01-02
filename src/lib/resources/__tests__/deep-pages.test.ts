import { describe, expect, it } from "vitest";

import { type DeepPage, KEEP, pageErrors } from "../deep-pages";
import { placesOf, type Room, roomErrors, type RoomSection, toViewRoom } from "../room";

const page = (over: Partial<DeepPage> = {}): DeepPage => ({ name: "Feel it", level: "simple", scene: "plane-tilt", alt: "A tray", title: "Tilt $x$", ...over });
const three = { see: "S", why: "W", numbers: "N", same: "T" };
const idea = (pages?: DeepPage[], over: object = {}) => ({ id: "i", title: "I", kind: "idea", text: "Full", three, pages, ...over }) as RoomSection;
const room = (s: RoomSection): Room => ({ title: "R", minutes: 5, big: "B", sections: [s] });
const view = (s: RoomSection) => toViewRoom(room(s), { extended: true, trial: false }).sections[0];

describe("the deeper pages of an idea", () => {
  const pages = [
    page({ text: "Turn it to **[[t]]**.", controls: [{ kind: "slide", key: "t", label: "Tilt: [[t]]", min: 0, max: 9, step: 1, value: 3 }], look: "They tilt together." }),
    page({ name: "Keep it", level: "deep", keep: { sentence: "One is enough.", ask: "Why is $n$ enough?", ours: "It holds the tilt." } }),
  ];

  it("go out as HTML, with their gaps still open and their numbers as they were", () => {
    const [first, last] = view(idea(pages)).pages!;
    expect(first.title).toContain("katex");
    expect(first.text).toBe("<p>Turn it to <strong>[[t]]</strong>.</p>");
    expect(first.controls![0]).toEqual(pages[0].controls![0]);
    expect(last.keep!.ask).toContain("katex");
  });

  it("leave a note without them exactly as it was", () => {
    expect({ ...view(idea(pages)), pages: undefined }).toEqual(view(idea()));
    expect(Object.keys(view(idea()))).not.toContain("pages");
  });

  it("give one place for the student's own words", () => {
    expect(placesOf(idea(pages))[KEEP]).toBe("Why is $n$ enough?");
    expect(placesOf(idea([pages[0]]))).not.toHaveProperty(KEEP);
  });

  it("have their texts checked with the rest of the note", () => {
    expect(roomErrors(room(idea(pages)))).toEqual([]);
    expect(roomErrors(room(idea([page({ look: "Cost $5" })]))).join()).toContain("Unbalanced");
    expect(roomErrors(room(idea([page({ title: "" })]))).join()).toContain("empty text");
    expect(roomErrors(room(idea(pages, { three: undefined }))).join()).toContain("follow the three ways");
  });
});

describe("what is wrong with a page", () => {
  const says = (...pages: DeepPage[]) => pageErrors(pages).join("; ");

  it("keeps one path: Simple, then Full, then In depth", () => {
    expect(says(page(), page({ level: "full" }), page({ level: "deep" }))).toBe("");
    expect(says(page({ level: "deep" }), page())).toContain("comes after a deeper page");
  });

  it("wants a picture that exists, a real range and a real choice", () => {
    expect(says(page({ scene: "plane-nothing" as never }))).toContain('no picture "plane-nothing"');
    expect(says(page({ controls: [{ kind: "slide", key: "t", label: "T", min: 0, max: 5, step: 1, value: 7 }] }))).toContain("bad range");
    expect(says(page({ controls: [{ kind: "choose", options: [{ label: "A", set: { a: 1 } }] }] }))).toContain("two options");
    expect(says(page({ guess: { ask: "Q", options: ["One"], then: "T" } }))).toContain("two options");
  });

  it("lets a gap stand between two formulas but not inside one", () => {
    expect(says(page({ text: "$a =$ [[l]], $b =$ [[m]]" }))).toBe("");
    expect(says(page({ text: "$a = [[l]]$" }))).toContain("inside maths");
  });

  it("wants an end for questions, and one place for their own words", () => {
    expect(says(page({ steps: [{ q: "Q", a: "A", line: "L" }] }))).toContain("need an end");
    const keep = { sentence: "S", ask: "A", ours: "O" };
    expect(says(page({ keep }), page({ keep }))).toContain("only one page");
  });
});

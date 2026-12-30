import { describe, expect, it } from "vitest";

import { indexOf, placesOf, type Room, roomErrors, type RoomSection, sectionsByPattern, sectionsBySkill, toViewRoom } from "../room";
import { gridGap, readout } from "../room-graph";

const play = { fn: "a*(x-p)*(x-q)", params: [{ name: "a", min: -3, max: 3, step: 1, value: 1 }, { name: "p", min: -5, max: 5, step: 1, value: -1 }, { name: "q", min: -5, max: 5, step: 1, value: 3 }], xRange: [-8, 8] as [number, number], yRange: [-9, 9] as [number, number], readouts: [{ label: "Middle", value: "x = {(p+q)/2}" }], task: "Move p." };
const room = (): Room => ({
  title: "Lines",
  minutes: 10,
  big: "A line has one gradient.",
  sections: [
    { id: "idea", kind: "idea", title: "Idea", text: "Look at $y = 2x$.", play, skills: ["graphs/reading"] },
    { id: "try", kind: "finish", title: "Try", stem: "Solve $2x = 4$.", steps: [{ do: "$x = 4 \\div 2$" }, { do: "$x = 2$", why: "Divide.", blank: true }], drill: "lines/solving" },
    { id: "more", kind: "deeper", title: "More", text: "Proof.", extended: true, skills: ["proof/rules", "graphs/reading"] },
    { id: "say", kind: "recall", title: "Say", items: [{ q: "What?", a: "That." }] },
  ],
});

describe("the same idea, simpler or in depth", () => {
  const idea = { id: "i", title: "I", kind: "idea" as const, text: "Full $x$", easy: "Easy", deep: "Deep $x^2$" };
  const room = (s: object): Room => ({ title: "R", minutes: 5, big: "B", sections: [s as RoomSection] });

  it("sends both beside the full text, and nothing where there is none", () => {
    const [s] = toViewRoom(room(idea), { extended: true, trial: false }).sections;
    expect([s.easy, s.deep]).toEqual(["<p>Easy</p>", expect.stringContaining("katex")]);
    expect(Object.keys(toViewRoom(room({ ...idea, easy: undefined, deep: undefined }), { extended: true, trial: false }).sections[0])).not.toContain("easy");
  });

  it("checks them like any other text", () => {
    expect(roomErrors(room(idea))).toEqual([]);
    expect(roomErrors(room({ ...idea, deep: "Cost $5" })).join()).toContain("Unbalanced");
    expect(roomErrors(room({ ...idea, easy: "" })).join()).toContain("empty text");
    expect(roomErrors(room({ id: "r", title: "R", kind: "ready", text: "T", easy: "E" })).join()).toContain("only an idea");
  });
});

describe("one idea, three ways", () => {
  const three = { see: "A strip, cut in half.", why: "One factor less: divide by $2$.", numbers: "$2^0 = 1$", same: "One cut is one division." };
  const idea = { id: "i", title: "I", kind: "idea" as const, text: "Full $x$", three };
  const room = (s: object): Room => ({ title: "R", minutes: 5, big: "B", sections: [s as RoomSection] });

  it("sends the three and what joins them", () => {
    const [s] = toViewRoom(room(idea), { extended: true, trial: false }).sections;
    expect(s.three).toEqual({ see: "<p>A strip, cut in half.</p>", why: expect.stringContaining("katex"), numbers: expect.stringContaining("katex"), same: "<p>One cut is one division.</p>" });
    expect(Object.keys(toViewRoom(room({ ...idea, three: undefined }), { extended: true, trial: false }).sections[0])).not.toContain("three");
  });

  it("wants all of them, with sound maths, and only under an idea", () => {
    expect(roomErrors(room(idea))).toEqual([]);
    expect(roomErrors(room({ ...idea, three: { ...three, same: undefined } })).join()).toContain("empty text");
    expect(roomErrors(room({ ...idea, three: { ...three, why: "Cost $5" } })).join()).toContain("Unbalanced");
    expect(roomErrors(room({ id: "r", title: "R", kind: "ready", text: "T", three })).join()).toContain("three ways");
  });
});

describe("exam question types", () => {
  const type = {
    id: "best", title: "Best value", kind: "type" as const, pattern: ["m-optimise"], clue: "Greatest", for: "Criterion D", marks: 2, spot: "S", plan: ["One", "Two"], stem: "Find $x$.",
    steps: [{ do: "$x = 1$", why: "W", marks: 1, see: "idea" }, { do: "$x = 2$", why: "W", marks: 1 }], trap: "T", twists: [{ change: "A", then: "B" }, { change: "C", then: "D" }], yours: { q: "Q $y$", a: "A" }, play,
  };
  const list = { id: "types", title: "Which type?", kind: "types" as const, text: "Name it." };
  const with_ = (change: object = {}, more: object = {}): Room => ({ ...room(), sections: [...room().sections, list, { ...type, ...change } as RoomSection, ...("id" in more ? [more as RoomSection] : [])] });

  it("passes a whole type and names what is missing", () => {
    expect(roomErrors(with_())).toEqual([]);
    const said = roomErrors(with_({ marks: 5, pattern: ["m-nothing"], plan: ["One"], steps: [{ do: "a", why: "b", marks: 2, see: "gone" }] })).join("\n");
    for (const part of ["give 2 marks, the question 5", 'no question type "m-nothing"', 'no section "gone"', "needs a plan"]) expect(said).toContain(part);
    const code = (marks: number, c: string) => roomErrors(with_({ steps: [{ do: "a", why: "b", marks, code: c }, { do: "a", why: "b", marks: 2 - marks }] })).join();
    expect([code(2, "M1 A1"), code(1, "A1 AG")]).toEqual(["", ""]);
    expect(code(1, "M2")).toContain("does not give 1 marks");
    expect(code(1, "B1")).toContain("is not a mark code");
    expect(roomErrors({ ...room(), sections: [...room().sections, type] }).join()).toContain("question types need their list");
  });

  it("points each of our question types at the part that solves it, by tier", () => {
    const index = indexOf(with_({}, { ...type, id: "prove", pattern: ["m-proof", "m-optimise"], extended: true }));
    expect(index.find((s) => s.id === "best")).toEqual({ id: "best", pattern: ["m-optimise"] });
    expect(sectionsByPattern(index, true)).toEqual({ "m-optimise": "best", "m-proof": "prove" });
    expect(sectionsByPattern(index, false)).toEqual({ "m-optimise": "best" });
  });

  it("sends its texts as HTML with the graph, and takes writing at the model and the last question", () => {
    const s = toViewRoom(with_(), { extended: true, trial: false }).sections.at(-1)!;
    expect(s.type).toMatchObject({ marks: 2, for: "Criterion D", steps: [{ marks: 1, see: "idea" }, { marks: 1 }] });
    expect(s.type!.steps[0].do).toContain("katex");
    expect(s.play).toEqual(play);
    expect(JSON.stringify(s)).not.toContain("m-optimise");
    expect(placesOf(type)).toEqual({ note: null, model: "Find $x$.", yours: "Q $y$" });
  });

  it("keeps a graph's grid readable, however large the values", () => {
    expect([7, 12, 20, 40].map(gridGap)).toEqual([1, 2, 5, 5]);
    for (const span of [41, 130, 140, 2000, 98765]) {
      expect(span / gridGap(span)).toBeLessThanOrEqual(8);
      expect(span / gridGap(span)).toBeGreaterThan(3);
    }
  });
});

describe("Concept Room", () => {
  it("passes a good room and names what is wrong with a bad one", () => {
    expect(roomErrors(room())).toEqual([]);
    const bad = room();
    bad.sections[0] = { ...bad.sections[0], text: "$\\frac{1$", play: { ...play, params: [{ ...play.params[0], name: "x" }] } } as Room["sections"][number];
    bad.sections[1] = { ...bad.sections[1], id: "idea", steps: [{ do: "x" }] } as Room["sections"][number];
    bad.sections[2] = { ...bad.sections[2], text: '```diagram\n{"kind":"plane","alt":"A","elements":[{"point":[0,0],"pos":"left"}]}\n```' } as Room["sections"][number];
    const said = roomErrors(bad).join("\n");
    for (const part of ["must be one letter", "needs its own id", "leaves nothing to finish", "more: Diagram 1"]) expect(said).toContain(part);
    expect(roomErrors({ ...room(), sections: [] })).toHaveLength(1);
  });

  it("takes a figure with no curve, and says when it cannot be drawn", () => {
    const figure = { ...play, fn: undefined, circles: [["0", "0", "5"]] as [string, string, string][], shapes: [{ at: [["p", "0"], ["5*cos(q)", "5*sin(q)"]] as [string, string][], open: true }], points: [["p", "0"]] as [string, string][], names: ["P"] };
    const say = (now: object) => { const r = room(); r.sections[0] = { ...r.sections[0], play: { ...figure, ...now } } as Room["sections"][number]; return roomErrors(r).join(" "); };
    expect(say({})).toBe("");
    expect(say({ circles: [], shapes: [] })).toContain("nothing to draw");
    expect(say({ names: ["P", "Q"] })).toContain("one name for each point");
    expect(say({ points: [["sqrt(p)", "0"]] })).toContain("no value at the start");
    expect(say({ shapes: [{ at: [["p", "0"]] }] })).toContain("two corners or more");
  });

  it("shows a Standard learner no Extended part, and a trial only the opening", () => {
    const ids = (r: ReturnType<typeof toViewRoom>) => r.sections.map((s) => s.id);
    expect(ids(toViewRoom(room(), { extended: true, trial: false }))).toEqual(["idea", "try", "more", "say"]);
    const standard = toViewRoom(room(), { extended: false, trial: false });
    expect(ids(standard)).toEqual(["idea", "try", "say"]);
    expect(standard.more).toBe(0);
    expect(JSON.stringify(standard)).not.toContain("Proof");
    const trial = toViewRoom(room(), { extended: true, trial: true });
    expect(ids(trial)).toEqual(["idea", "try"]);
    expect(trial.more).toBe(2);
    expect(JSON.stringify(trial)).not.toContain("That.");
  });

  it("points each skill at the first section this learner can read", () => {
    const index = indexOf(room());
    expect(JSON.stringify(index)).not.toContain("Proof");
    expect(sectionsBySkill(index, true)).toEqual({ "graphs/reading": "idea", "proof/rules": "more" });
    expect(sectionsBySkill(index, false)).toEqual({ "graphs/reading": "idea" });
  });

  it("opens with the whole idea, and says where it breaks", () => {
    const r = room();
    r.sections.unshift({ id: "start", kind: "start", title: "First", what: "A path.", how: "Step on.", flow: ["Look", "Read"], point: "One slope." });
    r.sections.push({ id: "limits", kind: "limits", title: "Limits", works: ["Any $x$."], breaks: [{ what: "A vertical line.", why: "You would divide by $0$." }] });
    expect(roomErrors(r)).toEqual([]);
    const view = toViewRoom(r, { extended: true, trial: false }).sections;
    expect(view[0]).toMatchObject({ how: expect.stringContaining("Step on."), point: expect.stringContaining("One slope."), items: [{ b: null }, { b: null }] });
    expect(view.at(-1)?.items?.map((i) => i.b === null)).toEqual([true, false]);
    r.sections[0] = { ...r.sections[0], point: "" } as Room["sections"][number];
    expect(roomErrors(r)).toEqual(["start: has an empty text"]);
  });

  it("asks, compares two or three ways and hides a slip, and names a check nobody can answer", () => {
    const r = room();
    const options = [{ t: "$1$", say: "Too small." }, { t: "$2$", say: "Yes.", right: true }, { t: "$3$", say: "Too big." }];
    r.sections.unshift(
      { id: "first", kind: "try", stage: "Part 1", title: "Try it", stem: "Find $x$.", tries: [{ did: "Guess.", shows: "Slow." }], now: "There is a rule." },
      { id: "ready", kind: "ready", title: "Ready?", text: "You need this.", check: [{ q: "What is $1 + 1$?", options }] },
      { id: "two", kind: "compare", title: "Two ways", stem: "Solve.", ways: [{ name: "Graph", steps: ["Draw."] }, { name: "Algebra", steps: ["Divide."] }], which: "Either." },
      { id: "slip", kind: "spot", title: "Find it", stem: "Solve $2x = 4$.", lines: ["$2x = 4$", "$x = 8$"], wrong: 1, why: "Divide.", right: "$x = 2$" },
    );
    expect(roomErrors(r)).toEqual([]);
    const view = toViewRoom(r, { extended: true, trial: false }).sections;
    expect(view[0]).toMatchObject({ stage: "Part 1", point: expect.stringContaining("There is a rule."), items: [{ b: expect.stringContaining("Slow.") }] });
    expect(view[1].check?.[0].options.map((o) => o.right)).toEqual([false, true, false]);
    expect(view[2].ways?.map((w) => w.name)).toEqual(["Graph", "Algebra"]);
    expect(view[3]).toMatchObject({ wrong: 1, how: expect.stringContaining("Divide.") });

    const compare = r.sections[2];
    r.sections[2] = { ...compare, ways: ["Graph", "Algebra", "GDC"].map((name) => ({ name, steps: ["Draw."] })) } as Room["sections"][number];
    expect(roomErrors(r)).toEqual([]);
    expect(toViewRoom(r, { extended: true, trial: false }).sections[2].ways?.map((w) => w.name)).toEqual(["Graph", "Algebra", "GDC"]);
    r.sections[2] = { ...compare, ways: ["1", "2", "3", "4"].map((name) => ({ name, steps: ["Draw."] })) } as Room["sections"][number];
    expect(roomErrors(r).join()).toContain("compares two or three ways");

    r.sections[1] = { ...r.sections[1], check: [{ q: "Which?", options: options.map((o) => ({ ...o, right: true })) }] };
    r.sections[2] = { ...r.sections[2], ways: [{ name: "Only one", steps: ["Draw."] }] } as Room["sections"][number];
    r.sections[3] = { ...r.sections[3], wrong: 5 } as Room["sections"][number];
    const said = roomErrors(r).join("\n");
    for (const part of ["one of them right", "compares two or three ways", "names no wrong line"]) expect(said).toContain(part);
  });

  it("reads values off the graph", () => {
    expect(readout("({(p+q)/2}, {a*p*q})", { a: 1, p: -1, q: 3 })).toBe("(1, −3)");
    expect(readout("{sqrt(b)}", { b: -4 })).toBe("none");
  });
});

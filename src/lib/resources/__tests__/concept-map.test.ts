import { describe, expect, it } from "vitest";

import { around, type ConceptMap, dpLabel, gapBefore, mapErrors, mapGaps, onRoute, standingOf, termWriter, toViewMap, trailTo, unexplained } from "../concept-map";

const at = (topic: string, section?: string) => [{ suite: "c", topic, ...(section && { section }) }];
const map = (): ConceptMap => ({
  concepts: [
    { id: "ratio", name: "Ratio", say: "One size beside another.", level: 0, needs: [] },
    { id: "slope", name: "Slope", say: "A ratio of $up$ to across.", also: ["slopes"], level: 1, needs: ["ratio"], up: ["rate"], at: at("a/lines", "idea") },
    { id: "line", name: "Line", say: "One slope.", level: 1, needs: ["slope"], at: at("a/lines", "more") },
    { id: "rate", name: "Rate", say: "Slope at a point.", level: 3, needs: ["line"], at: at("b/rates") },
  ],
});
const scope = { suite: "c", extended: true, trial: false, topics: new Map([["a/lines", false], ["b/rates", true]]), rooms: new Map([["a/lines", [{ id: "idea", drill: "lines/slope" }, { id: "more", extended: true }]]]), trialSections: 1 };
const see = (over: Partial<typeof scope> = {}) => new Map(toViewMap(map(), { ...scope, ...over }).map((c) => [c.id, c]));

describe("Concept map", () => {
  it("passes a good map and names what is wrong with a bad one", () => {
    expect(mapErrors(map())).toEqual([]);
    const bad = map();
    bad.concepts[0].needs = ["line"];
    bad.concepts[1].up = ["ratio"];
    bad.concepts[2].also = ["slopes"];
    bad.concepts[3].needs = ["gone"];
    const said = mapErrors(bad).join("\n");
    for (const part of ["higher floor", "round a loop", 'shares the word "slopes"', '"gone", which is not on the map', "which is not on a higher floor"]) expect(said).toContain(part);
  });

  it("explains each word once, never inside maths, and never inside another word", () => {
    const html = termWriter(map())("**Slopes** and slope, $slope$, a **ratio**, rationale.", new Set());
    expect(html.match(/data-term/g)).toHaveLength(2);
    expect(html).toContain('<span role="button" tabindex="0" class="rs-term" data-term="slope">Slopes</span>');
    expect(html).not.toMatch(/[\uE100-\uE102]/);
    expect(termWriter(null)("A slope.", new Set())).not.toContain("data-term");
  });

  it("gives a word the meaning it has in the topic being read", () => {
    const two = map();
    two.concepts[1] = { ...two.concepts[1], local: [{ word: "Pitch", in: "roofs/" }] };
    two.concepts[0] = { ...two.concepts[0], also: ["pitch"] };
    const meaning = (topic?: string) => /data-term="([^"]+)"/.exec(termWriter(two, topic)("The pitch.", new Set()))?.[1];
    expect(meaning("roofs/slate")).toBe(two.concepts[1].id);
    expect(meaning("music/notes")).toBe(two.concepts[0].id);
    expect(meaning()).toBe(two.concepts[0].id);
    expect(mapErrors(two)).toEqual([]);
    two.concepts[1].local = [{ word: "", in: "roofs/" }];
    expect(mapErrors(two).join()).toContain("local word");
  });

  it("opens notes and questions only where this learner may go", () => {
    expect(see().get("slope")).toMatchObject({ needs: ["ratio"], next: ["line"], up: ["rate"], open: { topic: "a/lines", section: "idea", drill: "lines/slope" } });
    expect(see().get("rate")).toMatchObject({ down: ["slope"], open: { topic: "b/rates", section: null, drill: null } });
    expect(see().get("ratio")?.open).toBeNull();
    const lower = see({ extended: false });
    expect([lower.get("line")?.open, lower.get("rate")?.open]).toEqual([null, null]);
    const trial = see({ trial: true });
    expect(trial.get("slope")?.say).toContain("across");
    expect(trial.get("line")).toMatchObject({ say: null, open: { section: null } });
    expect(see({ suite: "other" }).get("slope")?.open).toBeNull();
  });

  it("lays an idea out between what comes before, after and above it", () => {
    const { spots, links, left } = around([...see().values()], "slope");
    expect(left).toBe(0);
    expect(Object.fromEntries(spots.map((s) => [s.id, [s.step, s.floor]]))).toEqual({ slope: [0, 0], ratio: [-1, -1], line: [1, 0], rate: [0, 2] });
    expect(links).toContainEqual({ from: "slope", to: "rate", up: true });
    expect(trailTo([...see().values()], "rate")).toEqual(["ratio", "slope", "line", "rate"]);
  });

  it("says how much a student has done, from their marks, and where the way is weak", () => {
    const area = (key: string, tried: number, share: number, mastered = false) => ({ key, total: 10, tried, share, mastered });
    const topics = (slope: ReturnType<typeof area>) => new Map([["a/lines", { bank: { total: 30, done: 4 }, mastery: { subtopics: [{ ...area("lines", 0, 0), ultras: [slope] }] } }]]);
    const all = see();
    const before = [all.get("slope")!, all.get("ratio")!];
    expect(standingOf(all.get("slope")!, topics(area("lines/slope", 4, 0.5)))).toEqual({ state: "started", total: 10, tried: 4, share: 0.5 });
    // No set of its own: the topic's bank, which never reads as "strong".
    expect(standingOf(all.get("line")!, topics(area("lines/slope", 0, 0)))).toEqual({ state: "started", total: 30, tried: 4, share: null });
    expect(standingOf(all.get("ratio")!, topics(area("lines/slope", 0, 0)))).toBeNull();
    expect(gapBefore(before, topics(area("lines/slope", 4, 0.5)))?.id).toBe("slope");
    expect(gapBefore(before, topics(area("lines/slope", 0, 0)))?.id).toBe("slope");
    expect(gapBefore(before, topics(area("lines/slope", 10, 0.9, true)))).toBeNull();
  });

  it("shows the DP floors as one course sees them, and always where an idea leads there", () => {
    const at = (book: string, topic: string) => ({ suite: `dp-maths-${book}-hl`, topic: `n/${topic}` });
    const dp: ConceptMap = {
      concepts: [
        { id: "log", name: "Logarithm", say: "s", level: 2, needs: [], up: ["laws"] },
        { id: "laws", name: "Laws", say: "s", level: 3, needs: ["log"], at: [at("aa", "sl-1-7-laws"), at("ai", "ahl-1-9-laws")] },
        { id: "complex", name: "Complex", say: "s", level: 4, needs: ["laws"], at: [at("aa", "ahl-1-12-complex")] },
      ],
    };
    const view = toViewMap(dp, { suite: "myp", extended: true, trial: false, topics: new Map(), rooms: new Map(), trialSections: 2 });
    expect(dpLabel(view[1])).toBe("AA SL 1.7 · AI HL 1.9");
    expect([dpLabel(view[1], true), dpLabel(view[2], true)]).toEqual(["AA SL · AI HL", "AA"]);
    expect(onRoute(view, "AI").map((c) => [c.id, c.level])).toEqual([["log", 2], ["laws", 4]]);
    expect(onRoute(view, "AI")[1].next).toEqual([]);
    expect(onRoute(view, "AI", "complex")).toHaveLength(3);
    // One step only: the HL idea is two away and still stands on the board, joined to what is there.
    const { spots, links } = around(view, "log", 1);
    expect(spots.map((s) => s.id).sort()).toEqual(["complex", "laws", "log"]);
    expect(links).toContainEqual({ from: "laws", to: "complex", up: false });
  });

  it("finds the gaps: words nobody explains and ideas joined to nothing", () => {
    expect(unexplained(["A slope has a gradient and $limit$.", "Its Gradient."], map())).toEqual(["gradient"]);
    const loose = map();
    loose.concepts.push({ id: "alone", name: "Alone", say: "No links.", level: 1, needs: [] });
    expect(mapGaps(loose)).toEqual(["alone: nothing comes before it", "alone: joined to nothing", "alone: no course teaches it"]);
  });
});

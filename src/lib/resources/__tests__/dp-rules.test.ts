import { describe, expect, it } from "vitest";
import { DP_LEVELS, dpLevelOf } from "../levels";
import { readSuite } from "../suite-tree";
import { isDp } from "../types";
import { questionErrors, suiteQuestionErrors, suiteTreeErrors, type ImportQuestion } from "../validate";
import { DIAGRAM_LIMITS, diagramErrors } from "../diagram";
import { renderRich } from "../rich";

const part = (criterion: string) => ({
  label: "a",
  text: "Find $x$.",
  marks: 2,
  kind: "num",
  criterion,
  answer: [4],
  check: { values: ["2+2"] },
  solution: "$x = 4$.",
  scheme: ["M1 method", "A1 $4$"],
});

const q = (extra: Partial<ImportQuestion> & { criterion?: string } = {}): ImportQuestion => {
  const { criterion = "AO1", ...rest } = extra;
  return { code: "DP-AA-T-01", mode: "bank", stem: "Solve.", parts: [part(criterion)] as ImportQuestion["parts"], ...rest } as ImportQuestion;
};
const errs = (question: ImportQuestion, programme?: string) => questionErrors(question, undefined, { programme }).errors;

describe("DP question rules", () => {
  it("knows which programmes are DP", () => {
    expect(isDp("DP")).toBe(true);
    expect(isDp("IB DP")).toBe(true);
    expect(isDp("MYP")).toBe(false);
    expect(isDp(null)).toBe(false);
  });

  it("allows difficulty 1–7 and AO1–AO6 for DP only", () => {
    expect(errs(q({ difficulty: 7, criteria: ["AO2", "AO5"] }), "DP")).toEqual([]);
    expect(errs(q({ difficulty: 8 }), "DP").join()).toContain("difficulty 1–7");
    expect(errs(q({ criteria: ["A"] }), "DP").join()).toContain("AO1–AO6");
    expect(errs(q({ criterion: "B" }), "DP").join()).toContain("criterion must be AO1–AO6");
    // MYP keeps its rules
    expect(errs(q({ difficulty: 6, criterion: "A" }), "MYP").join()).toContain("difficulty 1–5");
    expect(errs(q({ criterion: "AO1" }), "MYP").join()).toContain("criterion must be A–E");
  });

  it("checks intents and paper", () => {
    expect(errs(q({ intents: ["model", "hence"], paper: "P2" }), "DP")).toEqual([]);
    expect(errs(q({ intents: [] }), "DP").join()).toContain("one to three intents");
    expect(errs(q({ intents: ["model", "vibes"] }), "DP").join()).toContain('intent "vibes"');
    expect(errs(q({ intents: ["model", "model"] }), "DP").join()).toContain("repeat");
    expect(errs(q({ paper: "P4" }), "DP").join()).toContain("paper is P1, P2, P3");
    expect(errs(q({ intents: ["model"], criterion: "A" }), "MYP").join()).toContain("intents are for DP");
  });

  it("keeps level 7 and Paper 3 to HL", () => {
    const suite = readSuite({
      branches: [
        {
          slug: "calculus",
          title: "Calculus",
          topics: [
            { slug: "sl-5-1-limits", title: "Limits", subtopics: [] },
            { slug: "ahl-5-12-continuity", title: "Continuity", extended: true, subtopics: [] },
          ],
        },
      ],
      skills: [{ slug: "reason", title: "Reasoning", subs: [{ slug: "proof", title: "Proof", leaves: [{ slug: "direct", title: "Direct" }] }] }],
      mocks: [],
    });
    const base = { skillPath: "reason/proof/direct" };
    expect(suiteQuestionErrors(q({ ...base, topic: "calculus/ahl-5-12-continuity", difficulty: 7, paper: "P3" }), suite)).toEqual([]);
    expect(suiteQuestionErrors(q({ ...base, topic: "calculus/sl-5-1-limits", difficulty: 7 }), suite).join()).toContain("HL only");
    expect(suiteQuestionErrors(q({ ...base, topic: "calculus/sl-5-1-limits", paper: "P3" }), suite).join()).toContain("Paper 3 is HL only");
  });

  it("refuses level 7 on a stored non-HL question (admin editor)", () => {
    const dp = { programme: "IB DP" };
    expect(questionErrors(q({ difficulty: 7 }), "Q", { ...dp, extended: false }).errors.join()).toContain("not on HL");
    expect(questionErrors(q({ difficulty: 7 }), "Q", { ...dp, extended: true }).errors).toEqual([]);
    expect(questionErrors(q({ difficulty: 7 }), "Q", dp).errors).toEqual([]);
  });

  it("checks years and DP mock keys against the programme", () => {
    const tree = (year: number, mocks: object[] = []) =>
      readSuite({
        branches: [{ slug: "b", title: "B", topics: [{ slug: "t", title: "T", year, subtopics: [] }] }],
        skills: [],
        mocks,
      });
    expect(suiteTreeErrors(tree(1), "IB DP")).toEqual([]);
    expect(suiteTreeErrors(tree(1), "MYP").join()).toContain("MYP years are 4 or 5");
    expect(suiteTreeErrors(tree(4), "IB DP").join()).toContain("DP years are 1 or 2");
    const mock = (key: string, tier?: string) => ({ key, title: key, minutes: 60, summary: "s", ...(tier ? { tier } : {}) });
    expect(suiteTreeErrors(tree(1, [mock("hl-mock-1-p1"), mock("hl-mock-1-p3", "extended")]), "IB DP")).toEqual([]);
    expect(suiteTreeErrors(tree(1, [mock("hl-mock-1")]), "IB DP").join()).toContain("ends in its paper");
    expect(suiteTreeErrors(tree(1, [mock("sl-mock-1-p3", "standard")]), "IB DP").join()).toContain("Paper 3 is HL only");
    expect(suiteTreeErrors(tree(4, [mock("mock-a")]), "MYP")).toEqual([]);
  });

  it("matches a paper question's paper to its mock", () => {
    const suite = readSuite({ branches: [], skills: [], mocks: [{ key: "hl-mock-1-p2", title: "M", minutes: 120, summary: "s", tier: "extended" }] });
    const paperQ = (paper: string) => q({ mode: "paper", mock: "hl-mock-1-p2", paper } as Partial<ImportQuestion>);
    expect(suiteQuestionErrors(paperQ("P2"), suite, "Q", "IB DP").join()).not.toContain("but mock");
    expect(suiteQuestionErrors(paperQ("P1"), suite, "Q", "IB DP").join()).toContain("but mock hl-mock-1-p2 is Paper 2");
    expect(suiteQuestionErrors(q({ year: 4 }), suite, "Q", "IB DP").join()).toContain("year is 1 or 2");
  });

  it("caps diagrams per text and curves per plane", () => {
    const plane = (fns: number) =>
      "```diagram\n" +
      JSON.stringify({ kind: "plane", alt: "curves", xRange: [0, 1], yRange: [0, 1], elements: Array.from({ length: fns }, () => ({ fn: "x" })) }) +
      "\n```";
    expect(diagramErrors(plane(DIAGRAM_LIMITS.curves))).toEqual([]);
    expect(diagramErrors(plane(DIAGRAM_LIMITS.curves + 1)).join()).toContain("fn and shade");
    const many = Array.from({ length: DIAGRAM_LIMITS.perText + 1 }, () => plane(1)).join("\n\n");
    expect(diagramErrors(many).join()).toContain("diagrams in one text");
    const html = renderRich(many);
    expect(html.match(/<svg/g)?.length).toBe(DIAGRAM_LIMITS.perText);
    expect(html).toContain("more than 4 diagrams");
  });

  it("names seven levels with Final Boss for HL only", () => {
    expect(DP_LEVELS.map((l) => l.name)).toEqual(["Tutorial", "Unlocked", "Locked In", "Cooking", "Built Different", "Main Character", "Final Boss"]);
    expect(dpLevelOf(7).hlOnly).toBe(true);
    expect(dpLevelOf(12).level).toBe(7);
    expect(dpLevelOf(null).level).toBe(3);
  });
});

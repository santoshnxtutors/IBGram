import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { bankLevelOf, bankLevels } from "../levels";
import {
  bankSectionOf,
  dpCourseOf,
  dpExamIntro,
  labelsFor,
  mockSetOf,
  mockSets,
  mockSetTitle,
  paperChipLabel,
  paperOfMock,
  paperRules,
  paperSections,
  sectionOf,
} from "../programme";
import { toView } from "../questions";
import { nextStep, type TopicView } from "../suite-dashboard";
import type { Question } from "../types";

describe("labelsFor", () => {
  it("keeps every MYP word as it was", () => {
    const myp = labelsFor("MYP", { subject: "Mathematics" });
    expect(myp.dp).toBe(false);
    expect(myp.objectives.map((o) => o.key)).toEqual(["A", "B", "C", "D"]);
    expect(myp.objectives[3].name).toBe("Applying mathematics in real-life contexts");
    expect(myp.objectiveWord).toBe("criterion");
    expect(myp.objectiveTitle("B")).toBe("Criterion B");
    expect(myp.isObjective("D")).toBe(true);
    expect(myp.isObjective("AO1")).toBe(false);
    expect(myp.angleObjective).toEqual({ know: "A", do: "A", reverse: "B", error: "C", explain: "C", use: "D" });
    expect(myp.rungName(1)).toBe("One criterion, easier");
    expect(myp.levels.map((l) => l.name)).toEqual(["Easy", "Medium", "Hard", "Extra hard"]);
    expect(myp.levelOf(4)).toBe("hard");
    expect(myp.tutorProgramme).toBe("myp");
    expect(myp.allYears).toBe("MYP 4–5");
    expect(myp.tiers).toEqual({ standard: "Standard", extended: "Extended", badge: "EXT" });
    expect(myp.examWindow).toBe("the May eAssessment");
    expect(myp.papers).toEqual([]);
    expect(myp.intents).toEqual([]);
    // Science keeps its own criterion names.
    expect(labelsFor("MYP", { subject: "Biology" }).objectives[1].name).toBe("Inquiring and designing");
  });

  it("gives DP assessment objectives, seven levels, papers and intents", () => {
    const hl = labelsFor("IB DP", { subject: "Mathematics", hl: true });
    expect(hl.dp).toBe(true);
    expect(hl.objectives.map((o) => o.key)).toEqual(["AO1", "AO2", "AO3", "AO4", "AO5", "AO6"]);
    expect(hl.objectiveWord).toBe("assessment objective");
    expect(hl.objectiveTitle("AO2")).toBe("AO2");
    expect(hl.isObjective("AO6")).toBe(true);
    expect(hl.isObjective("A")).toBe(false);
    expect(hl.angleObjective).toEqual({ know: "AO1", do: "AO1", reverse: "AO2", error: "AO3", explain: "AO3", use: "AO2" });
    expect(hl.rungName(3)).toBe("Two assessment objectives together");
    expect(hl.levels.map((l) => l.name)).toEqual(["Tutorial", "Unlocked", "Locked In", "Cooking", "Built Different", "Main Character", "Final Boss"]);
    expect(hl.levels.at(-1)).toMatchObject({ key: "7", top: true, band: "Beyond 7" });
    expect(hl.papers).toEqual(["P1", "P2", "P3"]);
    expect(hl.intents.map((i) => i.key)).toContain("hence");
    expect(hl.tutorProgramme).toBe("dp");
    expect(hl.allYears).toBe("DP 1–2");
    expect(hl.tiers).toEqual({ standard: "SL", extended: "HL", badge: "HL" });
    expect(hl.examWindow).toBe("the May exams");
    expect(hl.weakestWhy("AO2", "Problem solving")).toMatch(/^Assessment objective AO2 \(Problem solving\)/);
    // "DP" (the topic files' label) counts too.
    expect(labelsFor("DP").dp).toBe(true);
  });

  it("keeps Final Boss and Paper 3 for HL", () => {
    const sl = labelsFor("IB DP", { hl: false });
    expect(sl.levels.map((l) => l.key)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(sl.levelRange).toBe("Tutorial to Main Character");
    expect(sl.papers).toEqual(["P1", "P2"]);
  });
});

describe("bank levels", () => {
  it("reads MYP levels from difficulty 1–5 and DP levels 1–7", () => {
    expect([1, 3, 5].map((d) => bankLevelOf(false, d))).toEqual(["easy", "medium", "extra"]);
    expect([1, 4, 7, 9].map((d) => bankLevelOf(true, d))).toEqual(["1", "4", "7", "7"]);
    expect(bankLevels(true, true).map((l) => l.tone)).toEqual(["easy", "easy", "medium", "medium", "hard", "hard", "extra"]);
    expect(bankLevels(false, true).find((l) => l.top)?.key).toBe("extra");
  });
});

describe("DP papers", () => {
  it("tells AA from AI by code, slug or title", () => {
    expect(dpCourseOf({ code: "AA" })).toBe("AA");
    expect(dpCourseOf({ code: "AI SL" })).toBe("AI");
    expect(dpCourseOf({ code: null, slug: "dp-maths-ai-hl" })).toBe("AI");
    expect(dpCourseOf({ slug: "x", title: "DP Maths: Applications and Interpretation" })).toBe("AI");
    expect(dpCourseOf({ slug: "myp-extended-maths-4-5" })).toBeNull();
  });

  it("reads the paper from a mock key", () => {
    expect(paperOfMock("hl-mock-1-p1")).toBe("P1");
    expect(paperOfMock("sl-level-up-3-p2")).toBe("P2");
    expect(paperOfMock("hl-level-up-2-p3")).toBe("P3");
    expect(paperOfMock("mock-1")).toBeNull();
  });

  it("gives AA Paper 1 no calculator and every other paper the graphing calculator", () => {
    expect(paperRules("AA", "P1").calculator).toBe(false);
    expect(paperRules(null, "P1").calculator).toBe(false);
    expect(paperRules("AI", "P1").calculator).toBe(true);
    expect(paperRules("AA", "P2").calculator).toBe(true);
    expect(paperRules("AA", "P3")).toMatchObject({ calculator: true, sections: false, name: "Paper 3" });
    expect(paperRules("AA", "P1").sections).toBe(true);
    expect(paperRules("AA", "P2").sections).toBe(true);
    expect(paperRules(null, "P2").sections).toBe(true);
  });

  it("gives AI papers no sections: Paper 1 short-response, Paper 2 extended-response", () => {
    expect(paperRules("AI", "P1")).toMatchObject({ sections: false, style: "short-response questions" });
    expect(paperRules("AI", "P2")).toMatchObject({ sections: false, style: "extended-response questions" });
    expect(paperRules("AI", "P1").about).toMatch(/short-response questions only, with no sections/);
    expect(paperRules("AI", "P2").about).toMatch(/extended-response questions only, with no sections/);
    expect(dpExamIntro(paperRules("AI", "P1"), 90).join(" ")).not.toContain("Section");
    expect(paperChipLabel("AI", "P1")).toBe("Paper 1 · short");
    expect(paperChipLabel("AI", "P2")).toBe("Paper 2 · long");
    expect(paperChipLabel("AI", "P3")).toBe("Paper 3");
    expect(paperChipLabel("AA", "P1")).toBe("Paper 1");
  });

  it("writes the exam room intro from the rules", () => {
    const aa1 = dpExamIntro(paperRules("AA", "P1"), 120).join(" ");
    expect(aa1).toContain("You have 120 minutes");
    expect(aa1).toContain("Section A is short questions, Section B is long questions");
    expect(aa1).toContain("no-calculator paper");
    expect(aa1).not.toMatch(/eAssessment|criteri/i);
    expect(aa1).toMatch(/formula booklet for your course/i);
    const p3 = dpExamIntro(paperRules("AI", "P3"), 60).join(" ");
    expect(p3).toContain("HL only");
    expect(p3).toContain("55 marks");
    expect(p3).toContain("graph tool and calculator");
    expect(p3).not.toContain("Section A");
  });

  it("derives an AA paper's sections from its marks: leading short questions, trailing long ones", () => {
    const aa1 = paperRules("AA", "P1");
    const qs = (marks: number[]) => marks.map((m) => ({ marks: m }));
    expect(paperSections(aa1, qs([6, 6, 5, 6, 6, 7, 7, 7, 7, 17, 18, 18]))).toEqual([...Array(9).fill("A"), "B", "B", "B"]);
    // SL Section B questions are worth 13–15.
    expect(paperSections(paperRules("AA", "P2"), qs([6, 6, 7, 6, 6, 9, 14, 13, 13]))).toEqual(["A", "A", "A", "A", "A", "A", "B", "B", "B"]);
    expect(paperSections(aa1, qs([6, 12]))).toEqual(["A", "B"]);
    // Not clean: a short question after a long one, no long questions, or no short ones.
    expect(paperSections(aa1, qs([6, 17, 6, 18]))).toBeNull();
    expect(paperSections(aa1, qs([6, 7, 8]))).toBeNull();
    expect(paperSections(aa1, qs([17, 18]))).toBeNull();
    expect(paperSections(aa1, [])).toBeNull();
    // AI papers, Paper 3 and MYP have none.
    expect(paperSections(paperRules("AI", "P1"), qs([6, 6, 8]))).toBeNull();
    expect(paperSections(paperRules("AI", "P2"), qs([6, 15, 16]))).toBeNull();
    expect(paperSections(paperRules("AA", "P3"), qs([6, 28]))).toBeNull();
    expect(paperSections(null, qs([6, 17]))).toBeNull();
  });

  it("lets an explicit section tag win over the marks", () => {
    const aa1 = paperRules("AA", "P1");
    expect(paperSections(aa1, [{ marks: 2, section: "Section A" }, { marks: 2, section: "section-b" }])).toEqual(["A", "B"]);
    expect(paperSections(aa1, [{ marks: 15, section: "section-a" }, { marks: 15, section: "section-b" }])).toEqual(["A", "B"]);
    // Tags out of order fall back to the marks.
    expect(paperSections(aa1, [{ marks: 6, section: "section-b" }, { marks: 15, section: "section-a" }])).toEqual(["A", "B"]);
    // A bank sub-topic slug is not a section tag.
    expect(paperSections(aa1, [{ marks: 6, section: "sequences/arithmetic" }, { marks: 15, section: "sequences/arithmetic" }])).toEqual(["A", "B"]);
  });

  it("classifies a bank question's AA section by its total marks", () => {
    expect(bankSectionOf(3)).toBe("A");
    expect(bankSectionOf(9)).toBe("A");
    expect(bankSectionOf(10)).toBe("B");
    expect(bankSectionOf(16)).toBe("B");
  });

  it("groups mock papers into sets in natural order", () => {
    expect(mockSetOf("hl-mock-3-p1")).toBe("hl-mock-3");
    expect(mockSetOf("sl-level-up-2-p2")).toBe("sl-level-up-2");
    expect(mockSetOf("mock-1")).toBe("mock-1");
    expect(mockSetTitle("HL Mock 3 · Paper 1")).toBe("HL Mock 3");
    expect(mockSetTitle("SL Level Up 2 · Paper 2")).toBe("SL Level Up 2");
    expect(mockSetTitle("Mock 1")).toBe("Mock 1");
    const m = (key: string, elite = false) => ({ key, title: key, elite, paper: paperOfMock(key) });
    const sets = mockSets([m("hl-mock-10-p2"), m("hl-mock-2-p1"), m("hl-mock-10-p1"), m("hl-mock-1-p3"), m("hl-mock-1-p1"), m("hl-level-up-1-p1", true)]);
    expect(sets.map((s) => s.key)).toEqual(["hl-level-up-1", "hl-mock-1", "hl-mock-2", "hl-mock-10"]);
    expect(sets.find((s) => s.key === "hl-mock-10")?.papers.map((p) => p.key)).toEqual(["hl-mock-10-p1", "hl-mock-10-p2"]);
    expect(sets.find((s) => s.key === "hl-mock-1")?.papers.map((p) => p.paper)).toEqual(["P1", "P3"]);
    expect(sets.map((s) => s.elite)).toEqual([true, false, false, false]);
  });

  it("reads a section A or B", () => {
    expect(sectionOf("Section A")).toBe("A");
    expect(sectionOf("section-b")).toBe("B");
    expect(sectionOf("Task 2")).toBeNull();
    expect(sectionOf(null)).toBeNull();
  });
});

describe("next step", () => {
  const topic = { path: "t", title: "Proof", ladder: { total: 5, passed: 0, rungs: [] } } as unknown as TopicView;
  const weak = [{ key: "AO2", name: "Problem solving", got: 1, max: 4, level: null, band: null }];
  it("names the weakest assessment objective for DP and the criterion for MYP", () => {
    expect(nextStep([topic], weak, [], labelsFor("IB DP"))?.why).toBe(
      "Assessment objective AO2 (Problem solving) is your weakest so far. Ladder questions train every assessment objective step by step.",
    );
    const mypWeak = [{ key: "B", name: "Investigating patterns", got: 1, max: 4, level: 1, band: "1–2" }];
    expect(nextStep([topic], mypWeak, [])?.why).toBe("Criterion B (Investigating patterns) is your weakest so far. Ladder questions train all four criteria step by step.");
    expect(nextStep([topic], [], [], labelsFor("IB DP"))?.why).toBe("Start the ladder: five rungs from one assessment objective to a full exam-style question.");
    expect(nextStep([topic], [], [])?.why).toBe("Start the ladder: five rungs from one criterion to a full exam-style task.");
  });
});

describe("bank view", () => {
  it("carries paper and intents to the browser, and never an answer", () => {
    const q: Question = {
      id: "q1",
      code: "DAA-PRF-B-01",
      mode: "bank",
      section: null,
      rung: null,
      angle: null,
      skill: null,
      criteria: ["AO1"],
      difficulty: 7,
      calculator: false,
      stem: "Prove it.",
      parts: [
        { label: "a", text: "Pick one.", marks: 1, kind: "mcq", criterion: "AO1", options: ["x", "y"], correct: 1, solution: "SECRET-SOLUTION" },
        { label: "b", text: "Find n.", marks: 2, kind: "num", criterion: "AO2", answer: [42], solution: "SECRET-WORKING", scheme: ["M1 SECRET-SCHEME", "A1 42"] },
      ],
      steps: null,
      position: 1,
      paper: "P3",
      intents: ["prove", "hence"],
    };
    const view = toView(q);
    expect(view.paper).toBe("P3");
    expect(view.intents).toEqual(["prove", "hence"]);
    const sent = JSON.stringify(view);
    expect(sent).not.toContain("SECRET");
    expect(sent).not.toContain("42");
    expect(sent).not.toMatch(/"correct"|"answer"|"solution"|"scheme"/);
  });
});

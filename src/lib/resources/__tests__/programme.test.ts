import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { bankLevelOf, bankLevels } from "../levels";
import { dpCourseOf, dpExamIntro, labelsFor, paperOfMock, paperRules, sectionOf } from "../programme";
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
    expect(paperRules("AI", "P2").sections).toBe(true);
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

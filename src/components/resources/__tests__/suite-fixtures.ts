import type { ViewQuestion } from "@/lib/resources/questions";
import type { Dashboard, TopicView } from "@/lib/resources/suite-dashboard";

/** Small suite dashboards and bank questions for the hub tests: one MYP, one DP (HL or SL). */

const rungs = [1, 2, 3, 4, 5].map((rung) => ({ rung, name: ["One criterion, easier", "One criterion, harder", "Two criteria together", "Three criteria together", "Timed exam-style task"][rung - 1], best: null, open: rung === 1, passed: false }));

function topic(path: string, title: string, extra: Partial<TopicView> = {}): TopicView {
  return {
    path,
    branch: "Algebra",
    title,
    year: null,
    extended: false,
    keyIdeas: null,
    bank: { total: 4, done: 1 },
    ladder: { total: 10, rungs, passed: 0 },
    mastery: { total: 0, subtopics: [] },
    ...extra,
  };
}

export function mypDashboard(): Dashboard {
  return {
    subject: "Mathematics",
    programme: "MYP",
    course: null,
    years: [4, 5],
    extended: true,
    family: [],
    until: null,
    topics: [topic("algebra/quadratics", "Quadratics"), topic("algebra/surds", "Surds", { extended: true })],
    skills: [],
    mocks: [
      { key: "mock-1", title: "Mock 1", minutes: 120, summary: "A full paper.", year: null, elite: false, lower: false, questions: 20, marks: 0, inProgress: null, attempts: [] },
      { key: "elite-1", title: "Elite 1", minutes: 120, summary: "Hard.", year: 5, elite: true, lower: false, questions: 20, marks: 0, inProgress: null, attempts: [] },
    ],
    criteria: [
      { key: "A", name: "Knowing and understanding", got: 6, max: 10, level: 5, band: "5–6" },
      { key: "B", name: "Investigating patterns", got: 2, max: 10, level: 2, band: "1–2" },
      { key: "C", name: "Communicating", got: 0, max: 0, level: null, band: null },
      { key: "D", name: "Applying mathematics in real-life contexts", got: 0, max: 0, level: null, band: null },
    ],
    totals: { bank: 8, ladder: 20, mastery: 0, done: 3 },
    split: null,
    grade: null,
    list: { saved: [], mistakes: [], mistakesTotal: 0 },
    remarks: [],
    writing: [],
    practice: { areas: [{ slug: "algebra", title: "Algebra" }], running: null, recent: [] },
    next: { kind: "rung", topic: "algebra/quadratics", rung: 1, title: "Quadratics · Rung 1", why: "Start the ladder." },
    weeksToExam: 20,
  };
}

/** "hl-mock-10-p2" → "HL Mock 10 · Paper 2", as the suite names its mock papers. */
function mockTitle(key: string): string {
  const m = /^(hl|sl)-(mock|level-up)-(\d+)-p([123])$/.exec(key);
  if (!m) return key;
  return `${m[1].toUpperCase()} ${m[2] === "mock" ? "Mock" : "Level Up"} ${m[3]} · Paper ${m[4]}`;
}

/** One DP mock paper for the dashboard: ten questions, never sat. */
export function dpMock(key: string, paper: "P1" | "P2" | "P3", elite = false, extra: Partial<Dashboard["mocks"][number]> = {}): Dashboard["mocks"][number] {
  return {
    key,
    title: mockTitle(key),
    minutes: paper === "P3" ? 60 : 120,
    summary: "A paper.",
    year: null,
    elite,
    lower: false,
    paper,
    questions: 10,
    marks: 0,
    inProgress: null,
    attempts: [],
    ...extra,
  };
}

export function dpDashboard(hl = true, course: "AA" | "AI" = "AA"): Dashboard {
  const objectives = [
    ["AO1", "Knowledge and understanding"],
    ["AO2", "Problem solving"],
    ["AO3", "Communication and interpretation"],
    ["AO4", "Technology"],
    ["AO5", "Reasoning"],
    ["AO6", "Inquiry approaches"],
  ] as const;
  return {
    subject: "Mathematics",
    programme: "IB DP",
    course,
    years: [1, 2],
    extended: hl,
    family: [],
    until: null,
    topics: [
      topic("number-and-algebra/sl-1-2-arithmetic", "1.2 Arithmetic sequences", {
        p3: 0,
        papers: { P1: { total: 3, done: 1 }, P2: { total: 1, done: 0 }, P3: { total: 0, done: 0 } },
      }),
      ...(hl
        ? [
            topic("number-and-algebra/ahl-1-15-proof", "1.15 Proof", {
              extended: true,
              p3: 2,
              papers: { P1: { total: 2, done: 0 }, P2: { total: 0, done: 0 }, P3: { total: 2, done: 1 } },
            }),
          ]
        : []),
    ],
    skills: [],
    mocks: hl ? [dpMock("hl-mock-1-p1", "P1"), dpMock("hl-mock-1-p2", "P2"), dpMock("hl-mock-1-p3", "P3"), dpMock("hl-level-up-1-p3", "P3", true)] : [dpMock("sl-mock-1-p1", "P1"), dpMock("sl-mock-1-p2", "P2")],
    criteria: objectives.map(([key, name], i) => ({ key, name, got: i === 1 ? 3 : 0, max: i === 1 ? 4 : 0, level: null, band: null })),
    totals: { bank: 8, ladder: 20, mastery: 0, done: 3 },
    split: null,
    grade: null,
    list: { saved: [], mistakes: [], mistakesTotal: 0 },
    remarks: [],
    writing: [],
    practice: { areas: [{ slug: "number-and-algebra", title: "Number and algebra" }], running: null, recent: [] },
    next: { kind: "rung", topic: "number-and-algebra/sl-1-2-arithmetic", rung: 1, title: "1.2 Arithmetic sequences · Rung 1", why: "Start the ladder." },
    weeksToExam: 20,
  };
}

export function bankQuestion(id: string, extra: Partial<ViewQuestion> = {}): ViewQuestion {
  return {
    id,
    code: `TST-${id}`,
    mode: "bank",
    section: null,
    rung: null,
    angle: null,
    skill: null,
    criteria: ["A"],
    difficulty: 2,
    calculator: false,
    position: 1,
    stem: "Solve.",
    stemHtml: "Solve.",
    tiles: null,
    marks: 2,
    parts: [{ label: "a", text: "Find x.", marks: 2, kind: "num", criterion: "A", unit: null, hint: null, options: null, html: "Find x.", optionsHtml: null }],
    ...extra,
  };
}

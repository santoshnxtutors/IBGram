import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bankQuestion, dpDashboard, mypDashboard } from "./suite-fixtures";

/**
 * The course page for DP Maths: AO1–AO6 where MYP has criteria, seven levels,
 * paper and intent filters, a Paper 3 studio for HL only, and an exam room
 * that follows each DP paper's calculator rule. MYP must read as before.
 */

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const actions = vi.hoisted(() => ({ bankQuestionsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/student/resources/suite-actions", () => ({
  bankQuestionsAction: actions.bankQuestionsAction,
  checkSuiteQuestionAction: vi.fn(),
  masterySetAction: vi.fn(),
  rungQuestionsAction: vi.fn(),
  submitSuiteSetAction: vi.fn(),
  startMockAction: vi.fn(),
  saveMockAction: vi.fn(),
  submitMockAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ saveTicksAction: vi.fn(), reportMistakeAction: vi.fn() }));

const { SuiteHub } = await import("../suite/SuiteHub");
const { ExamRoom } = await import("../suite/ExamRoom");
const { Breakdown } = await import("../Score");

const dpQuestions = [
  bankQuestion("d1", { criteria: ["AO1"], difficulty: 1, paper: "P1", intents: ["recall"] }),
  bankQuestion("d2", { criteria: ["AO2", "AO3"], difficulty: 4, paper: "P2", intents: ["model", "interpret"] }),
  bankQuestion("d3", { criteria: ["AO5"], difficulty: 7, paper: "P3", intents: ["prove"] }),
];

beforeAll(() => {
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
beforeEach(() => {
  actions.bankQuestionsAction.mockReset();
  actions.bankQuestionsAction.mockImplementation(async () => ({ ok: true, questions: dpQuestions, marks: {} }));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function openTab(name: RegExp) {
  await act(async () => {
    fireEvent.click(within(screen.getByRole("navigation", { name: /sections/ })).getByRole("button", { name }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
}

describe("DP course hub", () => {
  it("shows assessment objectives on Home, the DP tutor link and the May exams", () => {
    const { container } = render(<SuiteHub slug="dp-maths-aa-hl" title="DP Maths AA HL" dash={dpDashboard()} examPath="/exam/dp-maths-aa-hl" />);
    expect(screen.getByText("Where you stand, by assessment objective")).toBeInTheDocument();
    expect(screen.getByText("Weakest: AO2")).toBeInTheDocument();
    expect(screen.getByText("Inquiry approaches")).toBeInTheDocument();
    expect(screen.getByText("75% of the marks so far")).toBeInTheDocument();
    expect(screen.getByText("weeks to the May exams")).toBeInTheDocument();
    expect(container.querySelector('a[href*="programme=dp"]')).not.toBeNull();
    expect(container.innerHTML).not.toMatch(/MYP|eAssessment|Criterion/);
  });

  it("filters the bank by objective, paper, intent and the seven levels; Final Boss and Paper 3 for HL", async () => {
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={dpDashboard()} examPath="/exam/x" />);
    await openTab(/Question bank/);
    const objectives = screen.getByRole("group", { name: "Filter by assessment objective" });
    expect(within(objectives).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "AO1", "AO2", "AO3", "AO4", "AO5", "AO6"]);
    const papers = screen.getByRole("group", { name: "Filter by paper" });
    expect(within(papers).getAllByRole("button").map((b) => b.textContent)).toEqual(["All papers", "Paper 1", "Paper 2", "Paper 3"]);
    const levels = screen.getByRole("group", { name: "Filter by level" });
    expect(within(levels).getByText("Tutorial")).toBeInTheDocument();
    expect(within(levels).getByText("Final Boss")).toBeInTheDocument();
    expect(screen.getAllByText("Find x.")).toHaveLength(3);

    await act(async () => fireEvent.click(within(papers).getByRole("button", { name: "Paper 2" })));
    expect(screen.getAllByText("Find x.")).toHaveLength(1);
    await act(async () => fireEvent.click(within(papers).getByRole("button", { name: "All papers" })));

    const intent = screen.getByRole("combobox");
    expect(within(intent).getAllByRole("option").map((o) => o.textContent)).toEqual(["Every type", "Recall (1)", "Model (1)", "Interpret (1)", "Prove (1)"]);
    await act(async () => fireEvent.change(intent, { target: { value: "prove" } }));
    expect(screen.getAllByText("Find x.")).toHaveLength(1);
    expect(screen.getByText("Final Boss", { selector: "span.rounded-full" })).toBeInTheDocument();
  });

  it("hides Final Boss, Paper 3 and the studio from an SL holder", async () => {
    actions.bankQuestionsAction.mockImplementation(async () => ({ ok: true, questions: dpQuestions.slice(0, 2), marks: {} }));
    render(<SuiteHub slug="dp-maths-aa-sl" title="T" dash={dpDashboard(false)} examPath="/exam/x" />);
    expect(screen.queryByRole("button", { name: /Paper 3 studio/ })).toBeNull();
    await openTab(/Question bank/);
    const papers = screen.getByRole("group", { name: "Filter by paper" });
    expect(within(papers).queryByText("Paper 3")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Filter by level" })).queryByText("Final Boss")).toBeNull();
    expect(screen.getByText("Tutorial to Main Character")).toBeInTheDocument();
  });

  it("opens the Paper 3 studio for HL: P3 questions by topic and the P3 mocks", async () => {
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={dpDashboard()} examPath="/exam/x" />);
    await openTab(/Paper 3 studio/);
    expect(screen.getByText(/1 hour, 55 marks, two extended problem-solving questions/)).toBeInTheDocument();
    expect(actions.bankQuestionsAction).toHaveBeenCalledWith("dp-maths-aa-hl", "number-and-algebra/ahl-1-15-proof", "P3");
    // Only topics with Paper 3 questions are listed.
    expect(screen.getAllByText("1.15 Proof").length).toBeGreaterThan(0);
    expect(screen.queryByText("1.2 Arithmetic sequences")).toBeNull();
    expect(screen.getByText("hl-mock-1-p3")).toBeInTheDocument();
    expect(screen.getByText("hl-level-up-1-p3")).toBeInTheDocument();
    expect(screen.queryByText("hl-mock-1-p1")).toBeNull();
  });

  it("names DP rungs by assessment objective and filters mocks by paper", async () => {
    render(<SuiteHub slug="s" title="T" dash={dpDashboard()} examPath="/exam/x" />);
    await openTab(/Practice bank/);
    expect(screen.getByText("Rung 1: One assessment objective, easier")).toBeInTheDocument();
    expect(screen.getAllByText("HL").length).toBeGreaterThan(0);
    await openTab(/Mock exams/);
    expect(screen.queryByText(/eAssessment/)).toBeNull();
    await act(async () => fireEvent.click(within(screen.getByRole("group", { name: "Filter by paper" })).getByRole("button", { name: "Paper 1" })));
    expect(screen.getByText("hl-mock-1-p1")).toBeInTheDocument();
    expect(screen.queryByText("hl-mock-1-p2")).toBeNull();
  });

  it("says mock exams are coming soon when a course has none yet", async () => {
    render(<SuiteHub slug="s" title="T" dash={{ ...dpDashboard(), mocks: [] }} examPath="/exam/x" />);
    await openTab(/Mock exams/);
    expect(screen.getByRole("status")).toHaveTextContent(/coming soon.*no extra cost/i);
    expect(screen.queryByRole("group", { name: "Filter by paper" })).toBeNull();
  });
});

describe("MYP course hub is unchanged", () => {
  it("keeps criteria, MYP wording, four levels and no Paper 3", async () => {
    actions.bankQuestionsAction.mockImplementation(async () => ({ ok: true, questions: [bankQuestion("m1"), bankQuestion("m2", { difficulty: 5, criteria: ["B"] })], marks: {} }));
    const { container } = render(<SuiteHub slug="myp-extended-maths-4-5" title="T" dash={mypDashboard()} examPath="/exam/x" />);
    expect(screen.getByText("Where you stand, by criterion")).toBeInTheDocument();
    expect(screen.getByText("Weakest: Criterion B")).toBeInTheDocument();
    expect(screen.getByText("Level 3 · about band 5–6")).toBeInTheDocument();
    expect(screen.getByText("weeks to the May eAssessment")).toBeInTheDocument();
    expect(screen.getByText("Five rungs per topic, from one criterion to a timed exam-style task.")).toBeInTheDocument();
    expect(screen.getByText("Full papers in an exam room like the on-screen eAssessment.")).toBeInTheDocument();
    expect(container.querySelector('a[href*="programme=myp"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Paper 3 studio/ })).toBeNull();
    await openTab(/Question bank/);
    expect(actions.bankQuestionsAction).toHaveBeenCalledWith("myp-extended-maths-4-5", "algebra/quadratics");
    const criteria = screen.getByRole("group", { name: "Filter by criterion" });
    expect(within(criteria).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "A", "B", "C", "D"]);
    expect(within(criteria).getByRole("button", { name: "A" })).toHaveAttribute("title", "Criterion A: Knowing and understanding");
    expect(screen.queryByRole("group", { name: "Filter by paper" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    const levels = within(screen.getByRole("group", { name: "Filter by level" })).getAllByRole("button");
    expect(levels.map((b) => b.querySelector("span span")?.textContent)).toEqual(["All levels", "Easy", "Medium", "Hard", "Extra hard"]);
    expect(screen.getByText("Easy to extra hard")).toBeInTheDocument();
    expect(screen.getAllByText("EXT").length).toBeGreaterThan(0);
    await openTab(/Mock exams/);
    expect(screen.getByText(/built like the on-screen eAssessment/)).toBeInTheDocument();
    expect(screen.getByText("MYP 4–5 · 120 min")).toBeInTheDocument();
    expect(screen.getByText(/Five hard papers/)).toBeInTheDocument();
  });
});

describe("DP exam room", () => {
  const base = { slug: "s", title: "HL Mock 1 · Paper 1", minutes: 120, candidate: "C", code: "X", backHref: "/b", subject: "Mathematics", programme: "IB DP" };
  const live = (mockKey: string, course: "AA" | "AI") => (
    <ExamRoom
      {...base}
      mockKey={mockKey}
      course={course}
      resume={{ id: "sit", endsAt: new Date(Date.now() + 3_600_000).toISOString(), now: new Date().toISOString(), answers: {}, flags: [], questions: [bankQuestion("p1", { mode: "paper", section: "Section A" }), bankQuestion("p2", { mode: "paper", section: "Section B" })] }}
    />
  );

  it("writes the DP start page: sections, minutes and the calculator rule", () => {
    render(<ExamRoom {...base} mockKey="hl-mock-1-p1" course="AA" resume={null} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("You have 120 minutes");
    expect(text).toContain("Section A is short questions, Section B is long questions");
    expect(text).toContain("no-calculator paper");
    expect(text).not.toMatch(/eAssessment|three tasks|criteri/i);
    // The real DP exam gives the formula booklet on every paper.
    expect(text).toMatch(/formula booklet for your course/i);
    cleanup();
    render(<ExamRoom {...base} minutes={60} mockKey="hl-mock-1-p3" course="AA" resume={null} />);
    expect(document.body.textContent).toContain("55 marks in 1 hour");
    expect(document.body.textContent).toContain("graph tool and calculator");
  });

  it("hides the calculator on AA Paper 1 and gives the graph tool and calculator elsewhere", () => {
    render(live("hl-mock-1-p1", "AA"));
    const header = screen.getAllByRole("banner")[0];
    expect(within(header).queryByRole("button", { name: /Calculator/ })).toBeNull();
    expect(within(header).queryByRole("button", { name: /Graph/ })).toBeNull();
    // The formula booklet is on every DP paper, Paper 1 included.
    expect(within(header).getByRole("button", { name: /Formulae/ })).toBeTruthy();
    expect(screen.getByText("Section A")).toBeInTheDocument();
    expect(screen.getByText("Section B")).toBeInTheDocument();
    cleanup();
    render(live("hl-mock-1-p1", "AI"));
    const ai = screen.getAllByRole("banner")[0];
    expect(within(ai).getByRole("button", { name: /Calculator/ })).toBeInTheDocument();
    expect(within(ai).getByRole("button", { name: /Graph/ })).toBeInTheDocument();
  });

  it("keeps the MYP start page", () => {
    render(<ExamRoom {...base} programme="MYP" title="Mock 1" mockKey="mock-1" resume={null} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Like the on-screen exam, the paper has three tasks");
    expect(text).toContain("There is no graphing calculator and no handheld calculator.");
  });
});

describe("score breakdown", () => {
  it("names DP objectives as it names MYP criteria", () => {
    render(<Breakdown tally={{ AO2: { got: 1, max: 4 }, AO1: { got: 3, max: 4 } }} />);
    expect(screen.getByText("AO1 · Knowledge and understanding")).toBeInTheDocument();
    expect(screen.getByText("AO2 · Problem solving")).toBeInTheDocument();
  });
});

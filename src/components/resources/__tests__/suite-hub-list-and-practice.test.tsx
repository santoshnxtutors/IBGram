import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RemarkItem } from "@/lib/resources/remarks";
import type { ListItem } from "@/lib/resources/suite-dashboard";
import type { WritingItem } from "@/lib/resources/writing";
import { bankQuestion, dpDashboard, dpMock, mypDashboard } from "./suite-fixtures";

/** The practice paper maker, the MYP mock filter, the command-term filter, Save / Remind me later and My list. */

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const actions = vi.hoisted(() => ({
  bankQuestionsAction: vi.fn(),
  checkSuiteQuestionAction: vi.fn(),
  listQuestionsAction: vi.fn(),
  removeItemAction: vi.fn(),
  remarkAction: vi.fn(),
  reviewItemAction: vi.fn(),
  saveItemAction: vi.fn(),
  revealSuitePartAction: vi.fn(),
  masterySetAction: vi.fn(),
  rungQuestionsAction: vi.fn(),
  submitSuiteSetAction: vi.fn(),
  startMockAction: vi.fn(),
  saveMockAction: vi.fn(),
  submitMockAction: vi.fn(),
  roomAction: vi.fn(),
  conceptMapAction: vi.fn(),
  saveWritingAction: vi.fn(),
  typeQuestionsAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/student/resources/suite-actions", () => actions);
vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ saveTicksAction: vi.fn(), reportMistakeAction: vi.fn() }));
const { SuiteHub } = await import("../suite/SuiteHub");

const part = (text: string) => ({ label: "a", text, marks: 2, kind: "num" as const, criterion: "A" as const, unit: null, hint: null, options: null, html: text, optionsHtml: null });
const tab = async (name: RegExp) => {
  await act(async () => {
    fireEvent.click(within(screen.getByRole("navigation", { name: /sections$/ })).getByRole("button", { name }));
  });
};
const click = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  await act(async () => {
    fireEvent.click(within(within_).getByRole("button", { name }));
  });
};
const yesterday = new Date(Date.now() - 86_400_000).toISOString();
const mistake: ListItem = { kind: "mistake", ref: "b1", topic: "algebra/quadratics", title: "Quadratics", detail: "Question bank", remindAt: null, smart: false, step: 0, best: 1, max: 2 };

beforeAll(() => {
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.values(actions).forEach((a) => a.mockReset());
  const questions = [bankQuestion("b1", { parts: [part("Show that x = 2.")] }), bankQuestion("b2", { parts: [part("Find x.")] })];
  actions.bankQuestionsAction.mockResolvedValue({ ok: true, questions, marks: {}, notice: null, reveal: false });
  actions.listQuestionsAction.mockResolvedValue({ ok: true, questions: [questions[0]], reveal: false });
});
afterEach(cleanup);

describe("Mock exams", () => {
  it("makes an MYP practice paper by criterion, opening on the weakest", async () => {
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Mock exams/);
    const open = () => screen.getByRole("link", { name: /Open the paper/ });
    expect(open()).toHaveAttribute("href", "/exam/m/practice-30-b/");
    await click("Criterion D");
    await click("60 min");
    fireEvent.change(screen.getByLabelText("Topics"), { target: { value: "algebra" } });
    expect(open()).toHaveAttribute("href", "/exam/m/practice-60-in-algebra-d/");
  });

  it("makes a DP practice paper by paper: Paper 3 for HL only", async () => {
    render(<SuiteHub slug="d" title="DP" dash={dpDashboard()} examPath="/exam/d" />);
    await tab(/Mock exams/);
    const which = screen.getByRole("group", { name: "Practice paper: which paper" });
    expect(within(which).getAllByRole("button")).toHaveLength(3);
    await click("Paper 3", which);
    expect(screen.getByRole("link", { name: /Open the paper/ })).toHaveAttribute("href", "/exam/d/practice-30-p3/");
    cleanup();
    render(<SuiteHub slug="d" title="DP" dash={dpDashboard(false)} examPath="/exam/d" />);
    await tab(/Mock exams/);
    expect(within(screen.getByRole("group", { name: "Practice paper: which paper" })).getAllByRole("button")).toHaveLength(2);
  });

  it("filters MYP mocks by the sort of paper; a full MYP 5 paper is a full paper", async () => {
    const dash = mypDashboard();
    const base = dpMock("x", "P1");
    dash.mocks = [
      { ...base, key: "mock-1", title: "Mock 1", minutes: 120, year: 5, paper: null },
      { ...base, key: "criterion-bd-1", title: "Criterion B and D tasks", minutes: 45, paper: null },
      { ...base, key: "myp4-test-1", title: "MYP 4 test 1", minutes: 90, year: 4, paper: null },
    ];
    render(<SuiteHub slug="m" title="MYP" dash={dash} examPath="/exam/m" />);
    await tab(/Mock exams/);
    const bar = screen.getByRole("group", { name: "Filter mock papers" });
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["All papers3", "Full papers1", "One or two criteria1", "End-of-year tests1"]);
    await click(/One or two criteria/, bar);
    expect(screen.getByText("Criterion B and D tasks")).toBeInTheDocument();
    expect(screen.queryByText("Mock 1")).not.toBeInTheDocument();
  });
});

describe("the question bank", () => {
  it("filters by command term", async () => {
    await act(async () => void render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />));
    await tab(/Question bank/);
    await act(async () => void fireEvent.change(screen.getByLabelText("Command term"), { target: { value: "Show that" } }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("article")).toHaveTextContent("Show that x = 2.");
  });

  it("saves a question with a reminder, and it is on My list", async () => {
    actions.saveItemAction.mockResolvedValue({ ok: true, saved: { remindAt: new Date(Date.now() + 86_400_000).toISOString(), smart: true, step: 0 } });
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Save this question or set a reminder" })[0]));
    await click(/Let IBGram choose/);
    expect(actions.saveItemAction).toHaveBeenCalledWith("m", "question", "b1", "smart");
    expect(screen.getByRole("button", { name: /^Saved question: Back on/ })).toBeInTheDocument();
    await tab(/My list/);
    expect(screen.getByRole("button", { name: /^Saved question: Back on/ })).toBeInTheDocument();
  });

  it("says so when it cannot save", async () => {
    actions.saveItemAction.mockResolvedValue({ ok: false, error: "Your list is full." });
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await click("Save this topic or set a reminder");
    await click("Tomorrow");
    expect(screen.getByRole("alert")).toHaveTextContent("Your list is full.");
  });
});

describe("My list", () => {
  it("shows what is due on Home, and practises a mistake from a blank answer", async () => {
    const dash = mypDashboard();
    dash.list = { saved: [{ kind: "topic", ref: "algebra/surds", topic: "algebra/quadratics", title: "Surds", detail: "Topic", remindAt: yesterday, smart: false, step: 0 }], mistakes: [mistake], mistakesTotal: 1 };
    actions.checkSuiteQuestionAction.mockResolvedValue({
      ok: true,
      notice: null,
      result: { id: "b1", code: "x", got: 2, max: 2, parts: [{ label: "a", kind: "num", got: 2, max: 2, given: "2", correct: true, criterion: "A", note: null, solutionHtml: "s", expectedHtml: "2", scheme: [], claimable: [] }] },
    });
    actions.reviewItemAction.mockResolvedValue({ ok: true, done: false, saved: { remindAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), smart: true, step: 1 } });
    render(<SuiteHub slug="m" title="MYP" dash={dash} examPath="/exam/m" />);
    expect(screen.getByText("1 thing on your list is ready to review.")).toBeInTheDocument();
    await click("Review now");
    expect(screen.getByText("Question bank · 1 of 2 marks")).toBeInTheDocument();
    await click("Practise it");
    expect(actions.listQuestionsAction).toHaveBeenCalledWith("m", ["b1"]);
    expect(screen.queryByRole("button", { name: "Got it" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "2" } });
    await click(/^Check/);
    await click("Got it");
    expect(actions.reviewItemAction).toHaveBeenCalledWith("m", "mistake", "b1", true);
    await click(/Back to my list/);
    expect(screen.getByText(/^Back on/)).toBeInTheDocument();
  });

  it("reviews a due topic and opens it in the bank", async () => {
    const dash = mypDashboard();
    dash.list.saved = [{ kind: "topic", ref: "algebra/surds", topic: "algebra/quadratics", title: "Surds", detail: "Topic", remindAt: yesterday, smart: false, step: 0 }];
    render(<SuiteHub slug="m" title="MYP" dash={dash} examPath="/exam/m" />);
    await tab(/My list/);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Open topic" })[0]));
    expect(actions.bankQuestionsAction).toHaveBeenCalledWith("m", "algebra/surds");
  });
});

describe("Question bank", () => {
  it("keeps the question numbers folded away until asked for, and folds them again after a jump", async () => {
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    const box = screen.getByRole("navigation", { name: "Jump to a question" });
    expect(within(box).queryByRole("button", { name: "2" })).toBeNull();
    expect(within(box).getByText("0/2 checked")).toBeInTheDocument();
    await click("Go to a question", box);
    await click("2", box);
    expect(within(box).queryByRole("button", { name: "2" })).toBeNull();
    expect(within(box).getByRole("button", { name: "Go to a question" })).toHaveAttribute("aria-expanded", "false");
  });

  it("never shows one topic's questions under another: a late answer for the first topic is dropped", async () => {
    const waiting: Record<string, (v: unknown) => void> = {};
    actions.bankQuestionsAction.mockImplementation((_slug: string, topic: string) => new Promise((resolve) => (waiting[topic] = resolve)));
    const answer = (id: string, text: string) => ({ ok: true, questions: [bankQuestion(id, { parts: [part(text)] })], marks: {}, notice: null, reveal: false });
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await click(/^Surds/);
    await act(async () => waiting["algebra/surds"](answer("s1", "Simplify the surd.")));
    await act(async () => waiting["algebra/quadratics"](answer("q1", "Solve the quadratic.")));
    expect(screen.getByRole("heading", { name: "Surds" })).toBeInTheDocument();
    expect(screen.getByText("Simplify the surd.")).toBeInTheDocument();
    expect(screen.queryByText("Solve the quadratic.")).toBeNull();
  });
});

describe("full screen", () => {
  const onScreen = () => document.documentElement.hasAttribute("data-ibg-focus");

  it("gives the work the topic column, keeps what is typed, and always says how to leave", async () => {
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    const answer = screen.getAllByPlaceholderText("Your answer")[0];
    fireEvent.change(answer, { target: { value: "2" } });
    expect(screen.getByLabelText("Find a topic")).toBeInTheDocument();
    await click("Full screen");
    expect(onScreen()).toBe(true);
    expect(screen.queryByLabelText("Find a topic")).toBeNull();
    // The same box, not a new one.
    expect(screen.getAllByPlaceholderText("Your answer")[0]).toBe(answer);
    expect(answer).toHaveValue("2");
    await click("Exit full screen");
    expect(onScreen()).toBe(false);
    expect(screen.getByLabelText("Find a topic")).toBeInTheDocument();
  });

  it("opens the topics as a panel; Esc closes the panel first, then full screen", async () => {
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await click("Full screen");
    await click("Topics");
    const panel = screen.getByRole("dialog", { name: "Topics" });
    expect(within(panel).getByLabelText("Find a topic")).toBeInTheDocument();
    const esc = () => act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    await esc();
    expect(screen.queryByRole("dialog", { name: "Topics" })).toBeNull();
    expect(onScreen()).toBe(true);
    await esc();
    expect(onScreen()).toBe(false);
  });
});

describe("Concept room", () => {
  beforeEach(() => actions.conceptMapAction.mockResolvedValue({ ok: true, concepts: [] }));
  const view = {
    title: "Quadratics",
    minutes: 35,
    big: "One curve, several forms.",
    more: 0,
    sections: [
      { id: "idea", title: "The curve", kind: "idea", html: "<p>It is a parabola.</p>", drill: "quadratic-graphs" },
      { id: "finish", title: "The garden", kind: "finish", html: "<p>Find the area.</p>", items: [{ a: "<p>Set up</p>", b: null, blank: false }, { a: "<p>A = 162</p>", b: "<p>Units</p>", blank: true }] },
    ],
  };
  const taught = () => {
    const dash = mypDashboard();
    const area = { key: "quadratic-graphs", title: "Graphs", depth: "sub" as const, total: 10, angles: [], tried: 3, share: 0.6, mastered: false, ultras: [] };
    dash.topics[0] = { ...dash.topics[0], room: { "algebra/solve": "finish" }, mastery: { total: 10, subtopics: [area] } };
    return dash;
  };

  it("has no tab until a topic has a room", () => {
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    expect(screen.queryByRole("button", { name: /Concept room/ })).toBeNull();
  });

  it("teaches, keeps a blank step closed until asked, and drills the same idea", async () => {
    actions.roomAction.mockResolvedValue({ ok: true, room: view });
    actions.masterySetAction.mockResolvedValue({ ok: false, error: "No set yet." });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    expect(actions.roomAction).toHaveBeenCalledWith("m", "algebra/quadratics");
    expect(screen.getByText("It is a parabola.")).toBeInTheDocument();
    expect(screen.queryByText("A = 162")).toBeNull();
    await click("Check this step");
    expect(screen.getByText("A = 162")).toBeInTheDocument();
    await click(/Practise this idea/);
    expect(actions.masterySetAction).toHaveBeenCalledWith("m", { picks: [{ topic: "algebra/quadratics", section: "quadratic-graphs" }], size: 6 });
  });

  it("lets a student try first, explains a wrong pick, finds the slip, and says what to read again", async () => {
    const option = (a: string, b: string, right = false) => ({ a: `<p>${a}</p>`, b: `<p>${b}</p>`, right });
    actions.roomAction.mockResolvedValue({
      ok: true,
      room: {
        ...view,
        sections: [
          { id: "try", stage: "Part 1", title: "Try it", kind: "try", html: "<p>How wide?</p>", items: [{ a: "<p>Guess</p>", b: "<p>Slow</p>" }], point: "<p>There is a rule.</p>" },
          { ...view.sections[0], check: [{ q: "<p>What is it?</p>", options: [option("Line", "A line does not bend."), option("Curve", "It bends.", true), option("Circle", "It does not close.")] }] },
          { id: "two", title: "Two ways", kind: "compare", html: "<p>Solve</p>", ways: [{ name: "Graph", steps: ["<p>Draw</p>"] }, { name: "Algebra", steps: ["<p>Divide</p>"] }], point: "<p>Algebra is exact.</p>" },
          { id: "slip", title: "Find it", kind: "spot", html: "<p>Working</p>", items: [{ a: "<p>2x = 4</p>", b: null }, { a: "<p>x = 8</p>", b: null }, { a: "<p>So 8</p>", b: null }], wrong: 1, how: "<p>Divide, do not multiply.</p>", point: "<p>x = 2</p>" },
        ],
      },
    });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    expect(screen.queryByText("There is a rule.")).toBeNull();
    await click("I have tried: compare");
    expect(screen.getByText("There is a rule.")).toBeInTheDocument();

    await click(/^Line$/);
    expect(screen.getByText("A line does not bend.")).toBeInTheDocument();
    expect(screen.queryByText("Your quick checks")).toBeNull();
    await click(/^Curve$/);
    expect(screen.getByText("It bends.")).toBeInTheDocument();
    expect(screen.getByText(/0 of 1 right at the first pick/)).toBeInTheDocument();
    expect(screen.getByText("Read these once more:")).toBeInTheDocument();

    expect(screen.queryByText("Algebra is exact.")).toBeNull();
    await click("Compare with ours");
    expect(screen.getByText("Algebra is exact.")).toBeInTheDocument();

    await click(/So 8/);
    expect(screen.getByText("Look earlier")).toBeInTheDocument();
    expect(screen.queryByText("Divide, do not multiply.")).toBeNull();
    await click(/x = 8/);
    expect(screen.getByText("Divide, do not multiply.")).toBeInTheDocument();
  });

  it("shows the question types as cards, says where each is asked, and picks them by paper", async () => {
    const asked = (id: string, title: string, where: string) => ({
      id, title, kind: "type", html: "<p>Q</p>",
      type: { clue: `<p>Words of ${title}</p>`, for: where, marks: 7, spot: "<p>S</p>", plan: [`<p>First step of ${title}</p>`], steps: [], trap: "<p>T</p>", twists: [], yours: { q: "<p>Y</p>", a: "<p>A</p>" } },
    });
    const types = [asked("a", "Meet", "Paper 1 or 2, Section A"), asked("b", "Two planes", "Paper 1, Section B"), asked("c", "Letters", "Paper 1 or Paper 2"), asked("d", "Solid", "Paper 2, Section B"), asked("e", "Space", "Paper 3 (HL)")];
    actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [view.sections[0], { id: "types", title: "Which type?", kind: "types", html: "<p>Name it.</p>" }, ...types] } });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    const cards = () => within(screen.getByRole("list", { name: "Question types" })).getAllByRole("listitem");
    expect(cards()).toHaveLength(5);
    expect(cards()[0]).toHaveTextContent("Words of MeetStart:First step of MeetPaper 1Paper 2Section A7 marks");
    expect(cards()[4]).toHaveTextContent("Paper 3HL7 marks");
    const paper = screen.getByRole("group", { name: "Show the types for" });
    expect(within(paper).getAllByRole("button").map((b) => b.textContent)).toEqual(["All 5", "Paper 1 3", "Paper 2 3", "Paper 3 1"]);
    await click("Paper 3 1", paper);
    expect(cards()).toHaveLength(1);
    await click("All 5", paper);
    expect(cards()).toHaveLength(5);
  });

  it("teaches a question type line by line, then opens our own questions of it and comes back", async () => {
    const type = {
      clue: "<p>Greatest</p>", for: "Criterion D", marks: 3, spot: "<p>Two things pull.</p>", plan: ["<p>Name it</p>", "<p>Go halfway</p>"],
      steps: [{ do: "<p>I = 24 - n</p>", why: "<p>Price</p>", marks: 1, code: "M1", see: "idea" }, { do: "<p>n = 6</p>", why: "<p>Halfway</p>", marks: 2, see: "gone" }],
      trap: "<p>A price, not n.</p>", twists: [{ change: "<p>A full boat</p>", then: "<p>Take the end.</p>" }], yours: { q: "<p>48 m of rope</p>", a: "<p>144</p>" }, ours: 23,
    };
    actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [view.sections[0], { id: "types", title: "Which type?", kind: "types", html: "<p>Name it.</p>" }, { id: "best", title: "Best value", kind: "type", html: "<p>A boat tour</p>", type }] } });
    actions.typeQuestionsAction.mockResolvedValue({ ok: true, questions: [bankQuestion("b9", { parts: [part("Find the best price.")] })], notice: null, reveal: false });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    const list = screen.getByRole("list", { name: "Question types" });
    expect(within(list).getByRole("button", { name: "Best value" })).toBeInTheDocument();

    expect(screen.queryByText("I = 24 - n")).toBeNull();
    await click("Show me how, line by line");
    expect(screen.getByText("1 of 3 marks so far")).toBeInTheDocument();
    expect(screen.getByText("M1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "The idea behind this line: The curve" })).toBeInTheDocument();
    expect(screen.queryByText("n = 6")).toBeNull();
    await click("Next line");
    expect(screen.getByText("That is all 3 marks.")).toBeInTheDocument();
    // A line whose idea is not in this student's room has no door.
    expect(screen.getAllByRole("button", { name: /The idea behind this line/ })).toHaveLength(1);
    await click("See the whole answer");
    expect(screen.getByText("[2]")).toBeInTheDocument();
    expect(screen.queryByText("Halfway")).toBeNull();

    await click(/Practise our questions of this type/);
    expect(actions.typeQuestionsAction).toHaveBeenCalledWith("m", "algebra/quadratics", "best");
    expect(screen.getByText("Find the best price.")).toBeInTheDocument();
    await click("More of this type");
    expect(actions.typeQuestionsAction).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Back to how to solve it" })[0]);
    expect(screen.getByText("A boat tour")).toBeInTheDocument();
  });

  describe("the place a student was at", () => {
    const two = () => {
      const dash = taught();
      dash.topics[1] = { ...dash.topics[1], room: {} };
      return dash;
    };
    const course = () => render(<SuiteHub slug="m" title="MYP" dash={two()} examPath="/exam/m" />);
    const now = () => Object.fromEntries(new URLSearchParams(window.location.search));
    const pick = async (title: string) => click(new RegExp(`^${title}`));
    beforeEach(() => window.history.replaceState(null, "", "/course?utm=x"));
    afterEach(() => {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
      // The browser has it; the test page does not.
      Reflect.deleteProperty(window.HTMLElement.prototype, "scrollIntoView");
    });

    it("is the same topic and part after a refresh", async () => {
      const { topics } = two();
      const jump = vi.fn();
      window.HTMLElement.prototype.scrollIntoView = jump;
      actions.roomAction.mockResolvedValue({ ok: true, room: view });
      course();
      await tab(/Concept room/);
      await pick(topics[1].title);
      expect(now()).toMatchObject({ utm: "x", tab: "learn", topic: topics[1].path });
      cleanup();

      const part = view.sections[1].id;
      window.history.replaceState(null, "", `/course?tab=learn&topic=${encodeURIComponent(topics[1].path)}&part=${part}`);
      jump.mockClear();
      await act(async () => void course());
      expect(screen.getByRole("heading", { level: 2, name: topics[1].title })).toBeInTheDocument();
      expect(jump.mock.contexts.some((el) => (el as HTMLElement).id === `room-${part}`)).toBe(true);
      expect(actions.roomAction).toHaveBeenLastCalledWith("m", topics[1].path);
    });

    it("opens another topic at its start, not as far down as the last one was read", async () => {
      const { topics } = two();
      const jump = vi.fn();
      window.HTMLElement.prototype.scrollIntoView = jump;
      actions.roomAction.mockResolvedValue({ ok: true, room: view });
      course();
      await tab(/Concept room/);
      const starts = () => jump.mock.contexts.filter((el) => (el as HTMLElement).hasAttribute("data-work")).length;
      expect(starts()).toBe(0);
      const place = vi.spyOn(window.HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: -4000 } as DOMRect);
      await pick(topics[1].title);
      expect(starts()).toBe(1);
      await pick(topics[0].title);
      expect(starts()).toBe(2);
      place.mockRestore();
    });

    it("is kept for each tab, and a topic asked for wins", async () => {
      const { topics } = two();
      actions.roomAction.mockResolvedValue({ ok: true, room: view });
      course();
      await tab(/Concept room/);
      await pick(topics[1].title);
      await tab(/^Home/);
      expect(now().topic).toBeUndefined();
      await tab(/Concept room/);
      expect(screen.getByRole("heading", { level: 2, name: topics[1].title })).toBeInTheDocument();
      expect(now().topic).toBe(topics[1].path);
      cleanup();
      // Another day, from a plain link: this device still knows. Another course starts at its first topic.
      window.history.replaceState(null, "", "/course?tab=learn");
      await act(async () => void course());
      expect(screen.getByRole("heading", { level: 2, name: topics[1].title })).toBeInTheDocument();
      cleanup();
      window.history.replaceState(null, "", "/course?tab=learn");
      await act(async () => void render(<SuiteHub slug="other" title="MYP" dash={two()} examPath="/exam/m" />));
      expect(screen.getByRole("heading", { level: 2, name: topics[0].title })).toBeInTheDocument();
    });

    it("starts at the first topic when what was saved cannot be read", async () => {
      window.localStorage.setItem("ibg_places_m", '{"learn":{"topic":5},"bank":null');
      window.history.replaceState(null, "", "/course?tab=learn");
      actions.roomAction.mockResolvedValue({ ok: true, room: view });
      await act(async () => void course());
      expect(screen.getByRole("heading", { level: 2, name: two().topics[0].title })).toBeInTheDocument();
    });

    it("opens the first topic when the one in the address is not in this course", async () => {
      window.history.replaceState(null, "", "/course?tab=learn&topic=no/such&part=nowhere");
      actions.roomAction.mockResolvedValue({ ok: true, room: view });
      await act(async () => void course());
      expect(screen.getByRole("heading", { level: 2, name: two().topics[0].title })).toBeInTheDocument();
      expect(now().topic).toBe(two().topics[0].path);
    });
  });

  it("folds the parts list away for more reading space, and remembers it", async () => {
    actions.roomAction.mockResolvedValue({ ok: true, room: view });
    const { unmount } = render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    await click("Hide the parts, for more reading space");
    expect(window.localStorage.getItem("ibg_parts_small")).toBe("1");
    unmount();
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    await click(/^Show the \d+ parts$/);
    expect(screen.getByRole("button", { name: "Hide the parts, for more reading space" })).toBeInTheDocument();
    expect(window.localStorage.getItem("ibg_parts_small")).toBe("0");
  });

  it("offers how to solve the type under a slip in the bank", async () => {
    const dash = taught();
    dash.topics[0] = { ...dash.topics[0], how: { "m-optimise": "finish" } };
    actions.roomAction.mockResolvedValue({ ok: true, room: view });
    actions.bankQuestionsAction.mockResolvedValue({ ok: true, questions: [bankQuestion("b1", { pattern: "m-optimise" })], marks: {}, notice: null, reveal: false });
    actions.checkSuiteQuestionAction.mockResolvedValue({ ok: true, notice: null, result: { id: "b1", code: "x", got: 0, max: 2, parts: [{ label: "a", kind: "num", got: 0, max: 2, given: "5", correct: false, criterion: "A", note: null, solutionHtml: "s", expectedHtml: "2", scheme: [], claimable: [] }] } });
    render(<SuiteHub slug="m" title="MYP" dash={dash} examPath="/exam/m" />);
    await tab(/Question bank/);
    expect(screen.queryByRole("button", { name: "See how to solve this type" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Answer to question 1/), { target: { value: "5" } });
    await click(/^Check$/);
    await click("See how to solve this type");
    expect(screen.getByText("Find the area.")).toBeInTheDocument();
  });

  it("reads the same idea simply, in full or in depth: for the whole room, or one part alone", async () => {
    window.localStorage.clear();
    const part = (id: string) => ({ id, title: `Part ${id}`, kind: "idea", html: `<p>Full ${id}</p>`, easy: `<p>Easy ${id}</p>`, deep: `<p>Deep ${id}</p>` });
    actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [part("a"), part("b"), view.sections[1]] } });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    const shown = () => ["Easy a", "Full a", "Deep a", "Easy b", "Full b", "Deep b"].filter((t) => screen.queryByText(t)).join();
    const whole = screen.getByRole("group", { name: "How much detail in these notes" });
    expect(shown()).toBe("Full a,Full b");
    await click("In depth", whole);
    expect(shown()).toBe("Full a,Deep a,Full b,Deep b");
    await click("Simple", screen.getByRole("group", { name: "How much detail for Part a" }));
    expect(shown()).toBe("Easy a,Full b,Deep b");
    await click("Simple", whole);
    expect(shown()).toBe("Easy a,Easy b");
    // The choice is kept on this device; a part with one text has no switch.
    expect(window.localStorage.getItem("ibg_notes_depth")).toBe("simple");
    expect(screen.queryByRole("group", { name: "How much detail for The garden" })).toBeNull();
    window.localStorage.clear();
  });

  it("explains an idea three ways, with one of them in front on a phone", async () => {
    const three = { see: "<p>A strip</p>", why: "<p>One factor less</p>", numbers: "<p>Eight, four, two</p>", same: "<p>One cut is one division</p>" };
    actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [{ id: "a", title: "Powers", kind: "idea", html: "<p>Full</p>", three }] } });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    const ways = screen.getByRole("region", { name: "Three ways to understand: Powers" });
    for (const t of ["A strip", "One factor less", "Eight, four, two", "One cut is one division"]) expect(within(ways).getByText(t)).toBeInTheDocument();
    const behind = () => ["A strip", "One factor less", "Eight, four, two"].filter((t) => within(ways).getByText(t).closest("[class*='max-5xl:hidden']")).length;
    expect(behind()).toBe(2);
    await click("Say why", ways);
    expect(within(ways).getByText("One factor less").closest("[class*='max-5xl:hidden']")).toBeNull();
    expect(behind()).toBe(2);
  });

  it("shows only the parts for what the student needs today, by their own numbers, and brings the rest back", async () => {
    const part = (id: string, kind: string, extra: object = {}) => ({ id, title: `Part ${id}`, kind, html: `<p>Text ${id}</p>`, items: [], ...extra });
    const sections = [part("a", "idea", { stage: "Understand" }), part("b", "idea"), part("c", "idea"), part("d", "idea"), part("e", "example", { stage: "Do" }), part("f", "mistakes"), part("g", "exam", { stage: "Exam" }), part("h", "recall"), part("i", "deeper")];
    actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, more: 0, sections } });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Concept room/);
    const aims = screen.getByRole("group", { name: "What do you need today?" });
    const open = () => [...document.querySelectorAll<HTMLElement>("[data-part]")].map((e) => e.dataset.part).join("");
    expect(open()).toBe("abcdefghi");
    await click(/Get ready for the exam/, aims);
    expect(open()).toBe("fgh");
    // The part keeps its number in the whole room, and the stage it stands in is still named.
    expect(screen.getByText("Slips to avoid")).toHaveTextContent("Part 6: Slips to avoid");
    expect(screen.getByRole("heading", { name: "Do" })).toBeInTheDocument();
    await click("Show all 9 parts");
    expect(open()).toBe("abcdefghi");
  });

  describe("writing", () => {
    const recall = { id: "recall", title: "Say it", kind: "recall", items: [{ a: '<p>Why a <button type="button" data-term="curve">curve</button>?</p>', b: "<p>It bends.</p>" }] };
    const wrote = (extra: Partial<WritingItem> = {}): WritingItem => ({ ref: "algebra/quadratics#recall/0", topic: "algebra/quadratics", title: "Quadratics", section: "recall", part: "Say it", ask: "<p>Why a curve?</p>", text: "It goes round", said: null, at: "2026-12-20T10:00:00.000Z", ...extra });
    const open = async (writing: WritingItem[] | null = []) => {
      actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [view.sections[0], recall] } });
      const dash = taught();
      dash.writing = writing;
      render(<SuiteHub slug="m" title="MYP" dash={dash} examPath="/exam/m" />);
    };
    const type = async (box: HTMLElement, text: string) => {
      await act(async () => {
        fireEvent.change(box, { target: { value: text } });
        fireEvent.blur(box);
        // It goes once the press that left the box is over.
        await new Promise((done) => setTimeout(done, 5));
      });
    };

    it("saves by itself, shows ours beside it, and lists it with where it was written", async () => {
      actions.saveWritingAction.mockResolvedValue({ ok: true });
      await open();
      await tab(/Concept room/);
      expect(screen.queryByText("It bends.")).toBeNull();
      await type(screen.getByLabelText("Your answer"), "It turns at the top");
      expect(actions.saveWritingAction).toHaveBeenCalledWith("m", "algebra/quadratics", "recall", "0", { text: "It turns at the top", said: null });
      expect(screen.getByText(/^Saved /)).toBeInTheDocument();
      await click("Compare with ours");
      expect(screen.getByText("It bends.")).toBeInTheDocument();
      await click("Not yet");
      expect(actions.saveWritingAction).toHaveBeenLastCalledWith("m", "algebra/quadratics", "recall", "0", { text: "It turns at the top", said: "not" });
      await click("See all my writing");
      expect(screen.getByRole("heading", { name: /^My writing/ })).toBeInTheDocument();
      expect(screen.getByText("It turns at the top")).toBeInTheDocument();
      // What was asked comes along as words: nothing in it can be pressed here.
      expect(screen.getByText(/Why a curve/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "curve" })).toBeNull();
      // Back at that place, ours is already open beside it.
      await click("Open Say it in the notes");
      expect(screen.getByLabelText("Your answer")).toHaveValue("It turns at the top");
      expect(screen.getByText("It bends.")).toBeInTheDocument();
    });

    it("never loses words it could not save, and tries again", async () => {
      actions.saveWritingAction.mockRejectedValue(new Error("offline"));
      await open();
      await tab(/Concept room/);
      await type(screen.getByLabelText("Your answer"), "Mine");
      expect(screen.getByRole("alert")).toHaveTextContent("Not saved yet.");
      await tab(/My list/);
      expect(screen.getByText("· Not saved yet")).toBeInTheDocument();
      actions.saveWritingAction.mockResolvedValue({ ok: true });
      await tab(/Concept room/);
      expect(screen.getByLabelText("Your answer")).toHaveValue("Mine");
      await click("Try again");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(actions.saveWritingAction).toHaveBeenLastCalledWith("m", "algebra/quadratics", "recall", "0", { text: "Mine", said: null });
    });

    it("saves what was just typed when the student leaves", async () => {
      actions.saveWritingAction.mockResolvedValue({ ok: true });
      await open();
      await tab(/Concept room/);
      fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "Half a" } });
      expect(actions.saveWritingAction).not.toHaveBeenCalled();
      await tab(/Mock exams/);
      expect(actions.saveWritingAction).toHaveBeenCalledWith("m", "algebra/quadratics", "recall", "0", { text: "Half a", said: null });
    });

    it("keeps one note under any part", async () => {
      actions.saveWritingAction.mockResolvedValue({ ok: true });
      await open();
      await tab(/Concept room/);
      await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: "Write a note here" })[0]);
      });
      await type(screen.getByLabelText("My note"), "Ask about this");
      expect(actions.saveWritingAction).toHaveBeenCalledWith("m", "algebra/quadratics", "idea", "note", { text: "Ask about this", said: null });
    });

    it("shows no box over writing it could not read", async () => {
      await open(null);
      await tab(/Concept room/);
      expect(screen.getByText(/could not be opened just now/)).toBeInTheDocument();
      expect(screen.queryByLabelText("Your answer")).toBeNull();
      await click("Compare with ours");
      expect(screen.getByText("It bends.")).toBeInTheDocument();
    });

    it("filters by how close it was", async () => {
      await open([wrote({ said: "not" }), wrote({ ref: "algebra/quadratics#idea/note", section: "idea", part: "The curve", ask: null, text: "My own words" })]);
      await tab(/My list/);
      await click(/^Not yet 1/);
      expect(screen.getByText("It goes round")).toBeInTheDocument();
      expect(screen.queryByText("My own words")).toBeNull();
    });
  });

  describe("concept path", () => {
    const idea = (id: string, name: string, level: number, more = {}) => ({ id, name, level, say: `<p>${name} means this.</p>`, needs: [], next: [], up: [], down: [], dp: [], open: null, ...more });
    const concepts = [
      idea("factor", "Factor", 0, { next: ["curve"] }),
      idea("curve", "Parabola", 1, { needs: ["factor"], up: ["poly"], say: '<p>Built from a <button type="button" data-term="factor">factor</button>.</p>', open: { topic: "algebra/quadratics", section: "idea", drill: "quadratic-graphs" } }),
      idea("poly", "Polynomial", 4, { down: ["curve"] }),
    ];
    const open = async () => {
      actions.conceptMapAction.mockResolvedValue({ ok: true, concepts });
      actions.roomAction.mockResolvedValue({ ok: true, room: { ...view, sections: [{ ...view.sections[0], html: '<p>It is a <button type="button" data-term="curve">parabola</button>.</p>' }, view.sections[1]] } });
      render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
      await tab(/Concept room/);
    };

    it("explains a word where it is read, and every hard word inside the meaning", async () => {
      await open();
      await click("parabola");
      expect(within(screen.getByRole("dialog", { name: "What Parabola means" })).getByRole("button", { name: "Factor" })).toBeInTheDocument();
      await click("factor");
      expect(screen.getByRole("dialog", { name: "What Factor means" })).toHaveTextContent("You met this before MYP 4");
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("walks back, up and home again, and practises the idea alone", async () => {
      actions.masterySetAction.mockResolvedValue({ ok: false, error: "No set yet." });
      await open();
      await click("See the concept path");
      const stage = screen.getByRole("group", { name: /Concept path around Parabola/ });
      fireEvent.keyDown(stage, { key: "ArrowUp" });
      expect(screen.getByRole("heading", { name: "Polynomial" })).toBeInTheDocument();
      expect(screen.getByText(/not part of your course/)).toBeInTheDocument();
      await click("Last idea");
      expect(screen.getByRole("heading", { name: "Parabola" })).toBeInTheDocument();
      await click("Practise this idea");
      expect(actions.masterySetAction).toHaveBeenCalledWith("m", { picks: [{ topic: "algebra/quadratics", section: "quadratic-graphs" }], size: 6 });
      // From the student's own marks: 3 of 10 tried on this idea.
      expect(screen.getByText("10 questions on this idea")).toBeInTheDocument();
      expect(screen.getByText(/3 tried, 60% of the marks/)).toBeInTheDocument();
      expect(screen.getByText(/Your marks show nothing to go back to/)).toBeInTheDocument();
      await click("Read the concept");
      expect(screen.getByRole("heading", { name: "The curve" })).toBeInTheDocument();
    });
  });

  it("opens from the question bank", async () => {
    actions.roomAction.mockResolvedValue({ ok: true, room: view });
    render(<SuiteHub slug="m" title="MYP" dash={taught()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await click(/Learn this topic first/);
    expect(screen.getByText("It is a parabola.")).toBeInTheDocument();
  });
});

describe("Remarks", () => {
  const at = "2026-12-20T10:00:00.000Z";
  const said = (ref: string, extra: Partial<RemarkItem>): RemarkItem => ({ ref, topic: "algebra/quadratics", title: "Quadratics", detail: "Question bank", feel: null, whys: [], note: null, highlights: [], at, ...extra });
  const answer = (extra: object, saved: object | null = null) => ({ ok: true, item: said("b1", { at: new Date().toISOString(), ...extra }), saved });
  const card = () => screen.getAllByRole("article")[0];

  it("sits under a bank question: last try, how it felt, reasons, and My list for a struggle", async () => {
    actions.bankQuestionsAction.mockResolvedValue({ ok: true, questions: [bankQuestion("b1"), bankQuestion("b2")], marks: { b1: { best: 1, max: 2, at } }, notice: null, reveal: false });
    actions.remarkAction.mockResolvedValueOnce(answer({ feel: "struggling" }, { remindAt: new Date(Date.now() + 86_400_000).toISOString(), smart: true, step: 0 }));
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    expect(card()).toHaveTextContent("Last tried 20 Dec · best 1 of 2 marks");
    await click("Struggling", card());
    expect(actions.remarkAction).toHaveBeenCalledWith("m", "b1", { feel: "struggling", whys: [], note: null, highlights: [] });
    expect(within(card()).getByRole("button", { name: "Struggling" })).toHaveAttribute("aria-pressed", "true");
    expect(within(card()).getByRole("button", { name: /^Saved question: Back on/ })).toBeInTheDocument();
    actions.remarkAction.mockResolvedValueOnce(answer({ feel: "struggling", whys: ["slip"] }));
    await act(async () => {
      fireEvent.click(within(card()).getByLabelText("Small slip in the working"));
    });
    expect(actions.remarkAction).toHaveBeenLastCalledWith("m", "b1", { feel: "struggling", whys: ["slip"], note: null, highlights: [] });
  });

  it("puts the tick back when it could not be saved", async () => {
    actions.remarkAction.mockResolvedValueOnce({ ok: false, error: "Please try again." });
    render(<SuiteHub slug="m" title="MYP" dash={mypDashboard()} examPath="/exam/m" />);
    await tab(/Question bank/);
    await click("I'm OK with this", card());
    expect(within(card()).getByRole("alert")).toHaveTextContent("Please try again.");
    expect(within(card()).getByRole("button", { name: "I'm OK with this" })).toHaveAttribute("aria-pressed", "false");
  });

  it("filters the bank by remark, and a question stays put while its remark changes", async () => {
    render(<SuiteHub slug="m" title="MYP" dash={{ ...mypDashboard(), remarks: [said("b2", { feel: "later" })] }} examPath="/exam/m" />);
    await tab(/Question bank/);
    const filter = screen.getByLabelText("My remarks");
    expect(within(filter).getAllByRole("option").map((o) => o.textContent)).toEqual(["Every question", "Not tried yet (2)", "Will do (1)"]);
    fireEvent.change(filter, { target: { value: "later" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    actions.remarkAction.mockResolvedValueOnce({ ok: true, item: said("b2", { feel: "ok" }), saved: null });
    await click("I'm OK with this", card());
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("lists them in My list by topic, feeling and reason, and practises what is shown", async () => {
    const remarks = [
      said("b1", { feel: "struggling", whys: ["slip"], note: "Watch the sign" }),
      said("b2", { feel: "ok", whys: ["slip"], best: 1, max: 2, triedAt: at }),
      said("s1", { topic: "algebra/surds", title: "Surds", feel: "later", whys: ["slip"] }),
    ];
    render(<SuiteHub slug="m" title="MYP" dash={{ ...mypDashboard(), remarks }} examPath="/exam/m" />);
    expect(screen.getByText("From your own remarks")).toBeInTheDocument();
    await tab(/My list/);
    expect(screen.getByText(/You tick this most: small slip in the working \(3\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "algebra/quadratics" } });
    expect(screen.queryByRole("heading", { name: /^Surds/ })).toBeNull();
    const views = screen.getByRole("group", { name: "Filter my remarks" });
    expect(within(views).getAllByRole("button").map((b) => b.textContent)).toEqual(["All 2", "Struggling 1", "Felt OK, but lost marks 1", "I'm OK with this 1", "With my note 1"]);
    await click(/^Struggling/, views);
    expect(screen.getByText("“Watch the sign”")).toBeInTheDocument();
    await click("Practise it");
    expect(actions.listQuestionsAction).toHaveBeenCalledWith("m", ["b1"]);
  });
});

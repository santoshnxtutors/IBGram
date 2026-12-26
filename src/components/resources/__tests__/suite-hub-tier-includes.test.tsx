import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Dashboard } from "@/lib/resources/suite-dashboard";
import { bankQuestion, dpDashboard, dpMock, mypDashboard } from "./suite-fixtures";

/**
 * A higher tier includes the lower one, as the syllabus does (DP HL holds SL, MYP Extended holds Standard):
 * the lower tier's mocks in their own "extra practice" group, a "SL / Standard topics only" switch in the
 * bank, and progress shown for the shared part and the rest side by side. Lower-tier holders see none of it.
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
  revealSuitePartAction: vi.fn(),
  masterySetAction: vi.fn(),
  rungQuestionsAction: vi.fn(),
  submitSuiteSetAction: vi.fn(),
  startMockAction: vi.fn(),
  saveMockAction: vi.fn(),
  submitMockAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ saveTicksAction: vi.fn(), reportMistakeAction: vi.fn() }));

const { SuiteHub } = await import("../suite/SuiteHub");

const split: NonNullable<Dashboard["split"]> = {
  lower: { bank: { total: 3, done: 1 }, ladder: { total: 5, passed: 2 }, mastery: { total: 4, mastered: 1 } },
  higher: { bank: { total: 7, done: 0 }, ladder: { total: 5, passed: 0 }, mastery: { total: 2, mastered: 0 } },
};

/** DP AA HL with its SL papers, the per-tier bank counts and the progress split. */
function hlDash(): Dashboard {
  const dash = dpDashboard();
  dash.topics = dash.topics.map((t) => ({ ...t, lowerBank: t.extended ? { total: 0, done: 0 } : { total: 3, done: 1 } }));
  dash.mocks = [...dash.mocks, dpMock("sl-mock-1-p1", "P1", false, { lower: true }), dpMock("sl-mock-1-p2", "P2", false, { lower: true })];
  dash.split = split;
  return dash;
}

beforeAll(() => {
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
beforeEach(() => {
  actions.bankQuestionsAction.mockReset();
  actions.bankQuestionsAction.mockImplementation(async () => ({
    ok: true,
    questions: [
      bankQuestion("s1", { paper: "P1", stem: "Shared question.", stemHtml: "Shared question." }),
      bankQuestion("h1", { paper: "P1", extended: true, stem: "HL-only question.", stemHtml: "HL-only question." }),
    ],
    marks: {},
  }));
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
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

describe("HL includes SL on the course page", () => {
  it("lists the SL mocks in their own group below the HL mocks", async () => {
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={hlDash()} examPath="/exam/x" />);
    await openTab(/Mock exams/);
    const group = screen.getByRole("heading", { name: "SL papers: extra practice" }).closest("section");
    expect(group).not.toBeNull();
    expect(group?.textContent).toContain("Included with HL");
    expect(group?.textContent).toContain("Your HL course includes every SL paper");
    expect(within(group as HTMLElement).getByRole("list", { name: "SL Mock 1 papers" })).toBeInTheDocument();
    expect(within(group as HTMLElement).getByRole("link", { name: "Enter: SL Mock 1, Paper 1" })).toHaveAttribute("href", "/exam/x/sl-mock-1-p1/");
    // The HL papers stay the main list, outside the group.
    expect(within(group as HTMLElement).queryByText("HL Mock 1")).toBeNull();
    expect(screen.getByRole("list", { name: "HL Mock 1 papers" }).closest("section")).not.toBe(group);
  });

  it("shows progress on the SL part and the AHL part side by side", () => {
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={hlDash()} examPath="/exam/x" />);
    const section = screen.getByRole("heading", { name: "Where you stand: SL and AHL" }).closest("section") as HTMLElement;
    expect(within(section).getByText("SL part")).toBeInTheDocument();
    expect(within(section).getByText("AHL part")).toBeInTheDocument();
    expect(within(section).getByText("1 of 3 questions tried")).toBeInTheDocument();
    expect(within(section).getByText("2 of 5 rungs passed")).toBeInTheDocument();
    expect(within(section).getByText("1 of 4 sets mastered")).toBeInTheDocument();
    // (1/3 + 2/5 + 1/4) / 3 = 33%; the AHL part has nothing done yet.
    expect(within(section).getByText("33% done")).toBeInTheDocument();
    expect(within(section).getByText("0% done")).toBeInTheDocument();
  });

  it("keeps only the SL part in the bank when the switch is on: SL topics and their non-HL questions", async () => {
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={hlDash()} examPath="/exam/x" />);
    await openTab(/Question bank/);
    expect(screen.getAllByRole("button", { name: /1\.15 Proof/ }).length).toBeGreaterThan(0);
    expect(screen.getByText("Shared question.")).toBeInTheDocument();
    expect(screen.getByText("HL-only question.")).toBeInTheDocument();

    const toggle = screen.getAllByRole("button", { name: "SL topics only" })[0];
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await act(async () => fireEvent.click(toggle));
    expect(screen.getAllByRole("button", { name: "SL topics only" })[0]).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: /1\.15 Proof/ })).toBeNull();
    expect(screen.getByText("Shared question.")).toBeInTheDocument();
    expect(screen.queryByText("HL-only question.")).toBeNull();
    expect(window.localStorage.getItem("ibg_lower_only")).toBe("1");

    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "SL topics only" })[0]));
    expect(screen.getAllByRole("button", { name: /1\.15 Proof/ }).length).toBeGreaterThan(0);
    expect(screen.getByText("HL-only question.")).toBeInTheDocument();
  });

  it("gives an SL holder none of it", async () => {
    render(<SuiteHub slug="dp-maths-aa-sl" title="T" dash={dpDashboard(false)} examPath="/exam/x" />);
    expect(screen.queryByText(/Where you stand: SL/)).toBeNull();
    await openTab(/Question bank/);
    expect(screen.queryByRole("button", { name: "SL topics only" })).toBeNull();
    await openTab(/Mock exams/);
    expect(screen.queryByText("SL papers: extra practice")).toBeNull();
  });
});

describe("Extended includes Standard on the MYP course page", () => {
  it("names the Standard papers group, the switch and the split in MYP words", async () => {
    const dash = mypDashboard();
    dash.topics = dash.topics.map((t) => ({ ...t, lowerBank: t.extended ? { total: 0, done: 0 } : { total: 3, done: 1 } }));
    dash.mocks = [
      ...dash.mocks,
      { key: "standard-mock-1", title: "Standard mock 1", minutes: 120, summary: "A Standard paper.", year: null, elite: false, lower: true, questions: 15, marks: 0, inProgress: null, attempts: [] },
    ];
    dash.split = split;
    render(<SuiteHub slug="myp-extended-maths-4-5" title="T" dash={dash} examPath="/exam/x" />);
    expect(screen.getByRole("heading", { name: "Where you stand: Standard and Extended" })).toBeInTheDocument();
    expect(screen.getByText("Extended part")).toBeInTheDocument();

    await openTab(/Question bank/);
    expect(screen.getAllByRole("button", { name: "Standard topics only" }).length).toBeGreaterThan(0);

    await openTab(/Mock exams/);
    const group = screen.getByRole("heading", { name: "Standard papers: extra practice" }).closest("section") as HTMLElement;
    expect(group.textContent).toContain("Your Extended course includes every Standard paper");
    expect(group.textContent).not.toContain("HL");
    expect(within(group).getByText("Standard mock 1")).toBeInTheDocument();
  });
});

describe("estimated MYP grade on Home", () => {
  it("shows the grade and the four levels out of 32 once every criterion has enough work", () => {
    const dash = mypDashboard();
    dash.grade = { grade: 5, total: 21, levels: { A: 6, B: 4, C: 5, D: 6 } };
    render(<SuiteHub slug="myp-extended-maths-4-5" title="T" dash={dash} examPath="/exam/x" />);
    const panel = screen.getByText("Estimated MYP grade").closest("section") as HTMLElement;
    expect(within(panel).getByText("5")).toBeInTheDocument();
    expect(within(panel).getByText("A 6 + B 4 + C 5 + D 6 = 21 of 32")).toBeInTheDocument();
    expect(panel.textContent).toContain("best fit against the criterion descriptors");
  });

  it("says what is still needed before there is a grade, and shows none on DP", () => {
    render(<SuiteHub slug="myp-extended-maths-4-5" title="T" dash={mypDashboard()} examPath="/exam/x" />);
    expect(screen.getByText(/Your estimated MYP grade \(1–7\) appears once each of the four criteria/)).toBeInTheDocument();
    cleanup();
    render(<SuiteHub slug="dp-maths-aa-hl" title="T" dash={dpDashboard()} examPath="/exam/x" />);
    expect(screen.queryByText(/estimated MYP grade/i)).toBeNull();
  });
});

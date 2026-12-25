import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bankQuestion } from "./suite-fixtures";

vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ reportMistakeAction: vi.fn() }));

const { QuestionCard } = await import("../QuestionCard");

/** The card under "try first, then see": per-part stages from the server, and today's card when there are none. */

const q = bankQuestion("q1", {
  marks: 4,
  parts: [
    { label: "a", text: "Find x.", marks: 2, kind: "num", criterion: "A", unit: null, hint: "Collect like terms.", options: null, html: "Find x.", optionsHtml: null },
    { label: "b", text: "Find y.", marks: 2, kind: "num", criterion: "A", unit: null, hint: null, options: null, html: "Find y.", optionsHtml: null },
  ],
});
const base = { kind: "num" as const, criterion: "A", max: 2, correct: false, note: null, solutionHtml: "", expectedHtml: null, scheme: [], claimable: [] };
const staged = {
  id: "q1",
  code: "Q1",
  got: 0,
  max: 4,
  parts: [
    { ...base, label: "a", got: 0, given: "5", reveal: { stage: "retry" as const, route: null, triesLeft: 1, stuck: true } },
    { ...base, label: "b", got: 0, given: "", reveal: { stage: "open" as const, route: null, triesLeft: 2, stuck: true } },
  ],
};

afterEach(cleanup);

describe("QuestionCard under the reveal rule", () => {
  it("a wrong part says Not yet with its hint and stays open; the untried part stays open; Check and I'm stuck remain", () => {
    const onStuck = vi.fn();
    render(<QuestionCard q={q} number={1} answers={{ a: "5" }} onAnswer={() => {}} result={staged} reveal onCheck={() => {}} onStuck={onStuck} />);
    expect(screen.getByText("Not yet — try once more")).toBeTruthy();
    expect(screen.getByText("Collect like terms.")).toBeTruthy();
    expect((screen.getByLabelText("Answer to question 1 part (a)") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Answer to question 1 part (b)") as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByRole("button", { name: /Check/ })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "I'm stuck" })[1]);
    expect(onStuck).toHaveBeenCalledWith("b");
    expect(screen.queryByText("Worked solution")).toBeNull();
  });

  it("the method step shows one scheme line and Show full solution; the part is locked", () => {
    const onShow = vi.fn();
    const method = {
      ...staged,
      parts: [
        { ...staged.parts[0], scheme: [{ code: "M1", marks: 1, text: "adds", html: "adds the terms", index: 0 }], claimable: [true, false], reveal: { stage: "method" as const, route: "stuck" as const, triesLeft: 1, stuck: false } },
        staged.parts[1],
      ],
    };
    render(<QuestionCard q={q} number={1} answers={{ a: "5" }} onAnswer={() => {}} result={method} reveal onShowSolution={onShow} />);
    expect(screen.getByText("adds the terms")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show full solution" }));
    expect(onShow).toHaveBeenCalledWith("a");
    expect((screen.getByLabelText("Answer to question 1 part (a)") as HTMLInputElement).disabled).toBe(true);
  });

  it("right on the second try says so, with the first try that counted", () => {
    const second = {
      ...staged,
      parts: [
        { ...staged.parts[0], got: 2, correct: true, given: "6", reveal: { stage: "scheme" as const, route: "correct" as const, triesLeft: 0, stuck: false, counted: 0 } },
        staged.parts[1],
      ],
    };
    render(<QuestionCard q={q} number={1} answers={{ a: "6" }} onAnswer={() => {}} result={second} reveal />);
    expect(screen.getByText(/Right on your second try · first try counted: 0\/2/)).toBeTruthy();
  });

  it("without stages (tutors, enabled: false, mocks) the card shows and locks everything as before", () => {
    const legacy = {
      id: "q1",
      code: "Q1",
      got: 0,
      max: 4,
      parts: staged.parts.map((p) => ({ ...p, reveal: undefined, solutionHtml: "<p>full working</p>" })),
    };
    render(<QuestionCard q={q} number={1} answers={{ a: "5" }} onAnswer={() => {}} result={legacy} locked onCheck={() => {}} />);
    expect(screen.getAllByText("Worked solution")).toHaveLength(2);
    expect(screen.queryByText("I'm stuck")).toBeNull();
    expect(screen.queryByRole("button", { name: /Check/ })).toBeNull();
    expect((screen.getByLabelText("Answer to question 1 part (b)") as HTMLInputElement).disabled).toBe(true);
  });
});

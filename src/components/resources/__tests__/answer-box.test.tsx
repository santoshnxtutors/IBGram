import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ViewResult } from "@/lib/resources/questions";

import { bankQuestion } from "./suite-fixtures";

vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ reportMistakeAction: vi.fn() }));
const { QuestionCard } = await import("../QuestionCard");

const part = (label: string, kind: "num" | "expr" | "self") => ({ label, text: "", marks: 2, kind, criterion: "A" as const, unit: null, hint: null, options: null, html: "", optionsHtml: null });
const q = bankQuestion("q1", { marks: 6, parts: [part("a", "expr"), part("b", "num"), part("c", "self")] });
function Card({ result = null }: { result?: ViewResult | null }) {
  const [answers, set] = useState<Record<string, string>>({});
  return <QuestionCard q={q} number={1} answers={answers} onAnswer={(label: string, value: string) => set((a) => ({ ...a, [label]: value }))} result={result} onCheck={() => {}} />;
}
const type = (field: HTMLElement, value: string) => {
  act(() => field.focus());
  fireEvent.change(field, { target: { value } });
};
const leave = (field: HTMLElement) => act(() => field.blur());
afterEach(cleanup);

describe("an answer box", () => {
  it("shows the maths in the box once they leave it, and the typed line again when it is pressed", async () => {
    const { container } = render(<Card />);
    const a = screen.getByLabelText("Answer to question 1 part (a)");
    type(a, "1/(x+1)^2");
    expect(screen.getByText("Reads as")).toBeInTheDocument();
    expect(a).not.toHaveClass("sr-only");
    leave(a);
    await waitFor(() => expect(a).toHaveClass("sr-only"));
    // The box says it now: not twice.
    expect(screen.queryByText("Reads as")).toBeNull();
    fireEvent.click(container.querySelector("div[aria-hidden].cursor-text")!);
    await waitFor(() => expect(a).not.toHaveClass("sr-only"));
    expect(a).toHaveFocus();
    expect(a).toHaveValue("1/(x+1)^2");
  });

  it("leaves a plain number, and a line that cannot be read, as they were typed", async () => {
    render(<Card />);
    const a = screen.getByLabelText("Answer to question 1 part (a)");
    const b = screen.getByLabelText("Answer to question 1 part (b)");
    type(b, "12");
    leave(b);
    type(a, "1/(x+1");
    leave(a);
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Maths keys" })).toBeNull());
    expect(a).not.toHaveClass("sr-only");
    expect(b).not.toHaveClass("sr-only");
    expect(screen.getByText("A bracket is not closed.")).toBeInTheDocument();
  });

  it("draws working under the box while they write it", async () => {
    const { container } = render(<Card />);
    const c = screen.getByLabelText("Working for question 1 part (c)");
    type(c, "b^2 - 4ac = 9\nso two roots");
    await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(1));
    expect(c).not.toHaveClass("sr-only");
    leave(c);
    await waitFor(() => expect(c).toHaveClass("sr-only"));
    expect(screen.getByText("so two roots")).toBeInTheDocument();
  });
});

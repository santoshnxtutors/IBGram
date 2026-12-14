import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Markdown } from "../Markdown";

const quiz = [
  ":::quiz Check yourself",
  "Highest grade on Core 0580 | C | A* | B",
  "Weekend in UAE schools | Saturday-Sunday | Friday-Saturday",
  "See the tier section above.",
  ":::",
].join("\n");

const checklist = [":::checklist Before the lesson", "Laptop charged | Camera at eye level", "Paper printed | Tutor marks it live", ":::"].join("\n");

describe("interactive blog blocks", () => {
  it("renders every quiz option server-side and scores answers", () => {
    render(<Markdown content={quiz} />);
    expect(screen.getByRole("button", { name: "A*" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    fireEvent.click(screen.getByRole("button", { name: "Saturday-Sunday" }));
    expect(screen.getByText("You scored 1 of 2")).toBeTruthy();
    // Answered options stay focusable (aria-disabled) and a second click changes nothing.
    const picked = screen.getByRole("button", { name: /^B\b/ });
    expect(picked.hasAttribute("disabled")).toBe(false);
    expect(picked.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "A*" }));
    expect(screen.getByText("You scored 1 of 2")).toBeTruthy();
    expect(screen.getByText(/Question 2: (correct|not quite)/)).toBeTruthy();
    expect(screen.getByText("See the tier section above.")).toBeTruthy();
  });

  it("ticks checklist items and keeps them in localStorage", () => {
    localStorage.clear();
    render(<Markdown content={checklist} />);
    fireEvent.click(screen.getByLabelText(/Paper printed/));
    expect(screen.getByText("1 of 2 done")).toBeTruthy();
    expect(localStorage.getItem("ibg-check:Before the lesson")).toBe("1");
  });
});

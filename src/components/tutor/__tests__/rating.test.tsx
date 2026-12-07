import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { Rating } from "../marks";

describe("Rating", () => {
  it("is read as a number out of five, and draws it in fills rather than text", () => {
    const { container } = render(<Rating value={4} />);

    // The label is the meaning; the stars are for whoever can see them.
    expect(screen.getByRole("img", { name: "4 out of 5" })).toBeInTheDocument();
    // Orange is allowed here only because it is a FILL — the same token as
    // text fails WCAG AA, which is why the old Stars' hardcoded hex had to go.
    const fills = [...container.querySelectorAll("svg")].map((star) => star.style.fill);
    expect(fills).toEqual([
      "var(--ac-orange-500)",
      "var(--ac-orange-500)",
      "var(--ac-orange-500)",
      "var(--ac-orange-500)",
      "var(--ac-line-strong)",
    ]);
  });

  it("says a broken value is unrated instead of drawing it as a zero", () => {
    // Five empty stars would look like the worst score on the page, and a
    // zero is a score. "NaN out of 5" read aloud would be worse still.
    render(<Rating value={Number.NaN} />);
    expect(screen.getByText("Not rated")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

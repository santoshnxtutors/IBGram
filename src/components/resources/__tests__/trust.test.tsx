import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Trust } from "../Trust";

describe("Trust", () => {
  it("states the live question count only when the page speaks for the whole range", () => {
    const { container, rerender } = render(<Trust id="t" questions={26156} />);
    expect(container.textContent).toContain("All 26,156 questions have one");
    rerender(<Trust id="t" programme="dp" />);
    expect(container.textContent).not.toMatch(/All [\d,]+ questions/);
  });

  it("speaks of criteria only where they are marked, and links to who runs IBGram", () => {
    const { container, rerender } = render(<Trust id="t" programme="dp" />);
    expect(container.textContent).not.toContain("criterion");
    rerender(<Trust id="t" programme="myp" />);
    expect(container.textContent).toContain("criterion, A to D");
    expect(screen.getByRole("link", { name: /About IBGram/ }).getAttribute("href")).toMatch(/^\/about-us/);
    expect(container.textContent).toContain("not affiliated with or endorsed by the IB");
  });
});

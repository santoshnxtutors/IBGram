import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Trust } from "../Trust";

describe("Trust", () => {
  it("promises a worked solution, never a count of questions", () => {
    const { container } = render(<Trust id="t" />);
    expect(container.textContent).toContain("every part of every question shows how to do it");
    expect(container.textContent).not.toMatch(/[\d,]+\+? questions/);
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

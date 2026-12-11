import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { Field, tutorField } from "../chrome";

/**
 * The house form field, which replaces six local copies of the same three
 * lines. What a copy gets wrong is never the colour — it is the parts a
 * screenshot cannot show: a label not tied to its input, or a reset that
 * removes the only focus ring a field has. So those are what is pinned here.
 */
describe("Field", () => {
  it("ties its label to the control, so a click focuses it and a screen reader names it", () => {
    render(
      <Field id="ifsc" label="IFSC" hint="11 characters, like HDFC0001234.">
        <input id="ifsc" {...tutorField()} />
      </Field>,
    );

    expect(screen.getByLabelText("IFSC").tagName).toBe("INPUT");
    expect(screen.getByText("11 characters, like HDFC0001234.")).toBeInTheDocument();
  });

  it("renders no empty hint line when there is no hint", () => {
    const { container } = render(
      <Field id="headline" label="Headline">
        <input id="headline" />
      </Field>,
    );

    // The label and the input, and nothing under them taking up a line.
    expect(container.firstElementChild?.children).toHaveLength(2);
  });
});

describe("tutorField", () => {
  it("lets a caller's class replace a default instead of both landing", () => {
    // A textarea needs its own height. If h-11 survived beside h-auto, which
    // one wins would be decided by stylesheet order, not by the caller.
    const { className } = tutorField("h-auto min-h-24");

    expect(className).toContain("h-auto");
    expect(className).not.toMatch(/\bh-11\b/);
  });

  it("carries the house colours and keeps the browser's focus outline", () => {
    const { className, style } = tutorField();

    expect(style).toEqual({ borderColor: "var(--tu-line-input, var(--ac-line-strong))", background: "var(--ac-surface)", color: "var(--ac-ink)" });
    // Outside the tutor shell nothing replaces the outline, so resetting it
    // here would leave a field with no visible focus at all.
    expect(className).not.toMatch(/\boutline-(none|hidden)\b/);
    // iOS zooms the page into any field under 16px.
    expect(className).toContain("max-md:text-[16px]");
  });
});

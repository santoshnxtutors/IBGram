import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(dashboard)/student/resources/suite-actions", () => ({ saveWritingAction: vi.fn(async () => ({ ok: true })) }));

import { ListContext } from "../suite/list-context";
import { PartContext, Write } from "../suite/Writing";
import { WrittenText } from "../Written";

type List = ComponentProps<typeof ListContext.Provider>["value"];
const box = () =>
  render(
    <ListContext.Provider value={{ slug: "s", writing: new Map(), write: vi.fn() } as unknown as List}>
      <PartContext.Provider value={{ topic: "t", title: "T", section: "s", part: "P", back: false }}>
        <Write place="try" ask={null} label="Your try" placeholder="Write" />
      </PartContext.Provider>
    </ListContext.Provider>,
  );
const type = (value: string) => {
  const field = screen.getByLabelText("Your try");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  return field;
};

describe("maths in a writing box", () => {
  it("is drawn while it is typed, and in the box once they leave it", async () => {
    const { container } = box();
    const field = type("so x^2 = 1/4");
    await waitFor(() => expect(container.querySelector(".katex .mfrac")).not.toBeNull());
    expect(field).not.toHaveClass("sr-only");
    fireEvent.blur(field);
    await waitFor(() => expect(field).toHaveClass("sr-only"));
    expect(container.querySelector(".katex .mfrac")).not.toBeNull();
    // What they typed is as it was, and the box opens again.
    expect(field).toHaveValue("so x^2 = 1/4");
    fireEvent.focus(field);
    expect(field).not.toHaveClass("sr-only");
  });

  it("leaves plain words as a plain box", () => {
    const { container } = box();
    const field = type("Two directions are enough.");
    fireEvent.blur(field);
    expect(container.querySelector(".katex")).toBeNull();
    expect(field).not.toHaveClass("sr-only");
  });

  it("never turns what they typed into HTML", async () => {
    const { container } = render(<WrittenText text={'<img src=x onerror="x"> x^2'} />);
    await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull());
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img");
  });
});

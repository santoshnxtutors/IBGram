import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { Sheet } from "../sheet";

/**
 * The student sheet (designstudent.md §8, §10): a native `<dialog>` that
 * starts on its `data-autofocus` control, hands Escape and backdrop presses
 * to its owner, and plays the exit while `leaving`.
 */

function renderSheet(onClose = vi.fn(), leaving = false) {
  const view = render(
    <Sheet labelledBy="sheet-title" onClose={onClose} leaving={leaving}>
      <h2 id="sheet-title">Cancel this class</h2>
      <textarea aria-label="Note" />
      <button type="button" data-autofocus>
        Keep the class
      </button>
    </Sheet>,
  );
  return { onClose, ...view };
}

describe("Sheet", () => {
  it("opens as a named dialog and starts on the data-autofocus control", () => {
    renderSheet();

    expect(screen.getByRole("dialog", { name: "Cancel this class" }).tagName).toBe("DIALOG");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep the class" }));
  });

  it("hands Escape to its owner instead of closing itself", () => {
    const { onClose } = renderSheet();
    const escape = new Event("cancel", { cancelable: true });

    screen.getByRole("dialog").dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a press on the backdrop, not on a drag out of a field", () => {
    const { onClose } = renderSheet();
    const dialog = screen.getByRole("dialog");

    fireEvent.pointerDown(screen.getByLabelText("Note"));
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("plays the exit while leaving", () => {
    const onClose = vi.fn();
    const { rerender } = renderSheet(onClose);
    const card = screen.getByRole("heading", { name: "Cancel this class" }).parentElement!;
    expect(card).not.toHaveClass("opacity-0");

    rerender(
      <Sheet labelledBy="sheet-title" onClose={onClose} leaving>
        <h2 id="sheet-title">Cancel this class</h2>
      </Sheet>,
    );

    expect(card).toHaveClass("opacity-0", "translate-y-4");
  });
});

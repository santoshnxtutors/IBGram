import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import { SHEET_OUT_MS, Sheet, useSheetExit } from "../sheet";

/**
 * The student sheet (designstudent.md §8, §10): a native `<dialog>` that
 * starts on its `data-autofocus` control, hands Escape and backdrop presses
 * to its owner, and plays the exit while `leaving`; `useSheetExit` times it.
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

function ExitHarness({ onClose, then }: { onClose: () => void; then?: () => void }) {
  const { leaving, leave } = useSheetExit(onClose);
  return (
    <button type="button" data-leaving={leaving} onClick={() => leave(then)}>
      Go
    </button>
  );
}

describe("useSheetExit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays the exit, closes after it, then is ready to play it again", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<ExitHarness onClose={onClose} />);
    const go = screen.getByRole("button", { name: "Go" });

    fireEvent.click(go);
    expect(go).toHaveAttribute("data-leaving", "true");
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SHEET_OUT_MS);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(go).toHaveAttribute("data-leaving", "false");
  });

  it("calls `then` instead of onClose when it is given one", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const then = vi.fn();
    render(<ExitHarness onClose={onClose} then={then} />);

    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    act(() => {
      vi.advanceTimersByTime(SHEET_OUT_MS);
    });

    expect(then).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

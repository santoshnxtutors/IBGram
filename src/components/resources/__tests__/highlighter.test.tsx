import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Highlight as Mark } from "@/lib/resources/highlights";
import { Highlighter } from "../suite/Highlighter";

/** The highlighter on real text: a stand-in for the browser's painter, the real places and ranges. */

const TEXT = '<p>Hence solve <span class="katex"><span>x2</span><span>x²</span></span> for a positive value.</p>';
const painted = (hue: string) => [...((CSS.highlights.get(`rs-hl-${hue}`) as unknown as Set<Range>) ?? [])].map(String);
const onChange = vi.fn();

function Card({ start = [] as Mark[], html = TEXT }) {
  const [marks, setMarks] = useState(start);
  return (
    <article>
      <div data-hl="stem" data-testid="stem" dangerouslySetInnerHTML={{ __html: html }} />
      <Highlighter
        highlights={marks}
        onChange={(next) => {
          onChange(next);
          setMarks(next);
        }}
      />
    </article>
  );
}
const texts = () => {
  const walk = document.createTreeWalker(screen.getByTestId("stem"), NodeFilter.SHOW_TEXT);
  const all: Node[] = [];
  while (walk.nextNode()) all.push(walk.currentNode);
  return all;
};
const select = (from: [number, number], to: [number, number]) => {
  const range = document.createRange();
  range.setStart(texts()[from[0]], from[1]);
  range.setEnd(texts()[to[0]], to[1]);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
    vi.runAllTimers();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  onChange.mockReset();
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("Highlight", class extends Set {});
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 20);
  Range.prototype.getClientRects = () => [new DOMRect(10, 10, 50, 20)] as unknown as DOMRectList;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the highlighter", () => {
  it("colours the words chosen, without the spaces round them, and clears them", () => {
    render(<Card />);
    select([0, 0], [0, 6]);
    fireEvent.click(screen.getByRole("button", { name: "Key word" }));
    expect(onChange).toHaveBeenCalledWith([{ block: "stem", from: 0, to: 5, of: 38, hue: "key" }]);
    expect(painted("key")).toEqual(["Hence"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear 1 highlight" }));
    expect(painted("key")).toEqual([]);
  });

  it("takes a formula whole", () => {
    render(<Card />);
    select([0, 6], [1, 1]);
    fireEvent.click(screen.getByRole("button", { name: "Given" }));
    expect(painted("given")).toEqual(["solve x2x²"]);
  });

  it("changes or removes a highlight that is tapped", () => {
    render(<Card start={[{ block: "stem", from: 0, to: 5, of: 38, hue: "key" }]} />);
    document.getSelection()!.removeAllRanges();
    fireEvent.click(screen.getByTestId("stem"), { clientX: 20, clientY: 15 });
    // The browser says "nothing is selected" just after a tap.
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.runAllTimers();
    });
    fireEvent.click(screen.getByRole("button", { name: "Careful" }));
    expect([painted("key"), painted("care")]).toEqual([[], ["Hence"]]);
    fireEvent.click(screen.getByTestId("stem"), { clientX: 20, clientY: 15 });
    fireEvent.click(screen.getByRole("button", { name: "Remove highlight" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("paints nothing on a question whose words have changed, and offers nothing outside a question", () => {
    render(<Card start={[{ block: "stem", from: 0, to: 5, of: 30, hue: "key" }]} />);
    expect(painted("key")).toEqual([]);
    document.getSelection()!.removeAllRanges();
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.runAllTimers();
    });
    expect(screen.queryByRole("group", { name: "Highlight these words" })).toBeNull();
  });

  it("is not there in a browser that cannot paint", () => {
    vi.stubGlobal("CSS", {});
    render(<Card />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

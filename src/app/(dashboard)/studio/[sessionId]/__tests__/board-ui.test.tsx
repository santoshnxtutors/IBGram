import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

/** The board's frame: what is around the canvas, and what is kept off it. */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

const { Board } = await import("../Board");

const open = (props: Partial<Parameters<typeof Board>[0]> = {}) =>
  sit(new Wire(), person("tutor"), (room) => (
    <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish {...props} />
  ));

beforeEach(() => {
  vi.useFakeTimers();
  new FakeRecord();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

describe("the board's frame", () => {
  it("does not repaint the canvas because somebody is drawing or scrolling", async () => {
    const t = await open();
    const before = t.canvas.repaints;
    for (let at = 0; at < 20; at += 1) {
      await t.canvas.draw(stroke(`s${at}`));
      await t.canvas.move({ scrollY: -at });
    }
    await advance(1_000);
    expect(t.canvas.repaints).toBe(before);
  });

  it("has a lesson's menu: no GitHub, Follow us or Discord, and nothing that changes the tutor's screen alone", async () => {
    const t = await open();
    expect(t.getAllByTestId(/^menu-/).map((item) => item.dataset.testid)).toEqual([
      "menu-SaveAsImage",
      "menu-Export",
      "menu-SearchMenu",
      "menu-ClearCanvas",
      "menu-Help",
    ]);
  });

  it("puts graph paper under the ink, and takes it away on request", async () => {
    const t = await open();
    expect(t.canvas.props.gridModeEnabled).toBe(true);
    fireEvent.click(t.getByTitle("Plain paper"));
    expect(t.canvas.props.gridModeEnabled).toBe(false);
  });

  it("offers a full board only when the classroom can go full screen", async () => {
    const toggle = vi.fn();
    const t = await open({ fullscreen: { on: false, toggle } });
    fireEvent.click(t.getByTitle("Full board: the board fills the screen"));
    expect(toggle).toHaveBeenCalledOnce();
    expect((await open()).queryByText("Full board")).toBeNull();
  });

  it("fits everything on the page into view, and never blows a word up to fill it", async () => {
    const t = await open();
    fireEvent.click(t.getByTitle("Fit everything on this page into view"));
    expect(t.canvas.fit).toHaveBeenCalledWith(undefined, expect.objectContaining({ fitToViewport: true, maxZoom: 1 }));
  });

  it("switches to the laser and back to the pen, and says which is in hand", async () => {
    const t = await open();
    const laser = () => t.getByRole("button", { name: "Laser pointer" });
    expect(laser()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(laser());
    expect(t.canvas.state.activeTool.type).toBe("laser");
    expect(laser()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(laser());
    expect(t.canvas.state.activeTool.type).toBe("freedraw");
  });

  it("gives a student the board to look at: no pen, no laser, no pages to add", async () => {
    const s = await open({ canDraw: false });
    expect(s.canvas.props.viewModeEnabled).toBe(true);
    for (const name of ["Laser", "Page", "Tag & templates"]) expect(s.queryByRole("button", { name })).toBeNull();
    expect(s.getByTitle("Plain paper")).toBeInTheDocument();
  });
});

describe("the scrollbars", () => {
  const thumb = (t: Awaited<ReturnType<typeof open>>, axis: "x" | "y") =>
    t.container.querySelector<HTMLElement>(`[data-axis="${axis}"]`)!;
  const down = (t: Awaited<ReturnType<typeof open>>) => {
    const { top, height } = thumb(t, "y").style;
    return { top, height };
  };

  it("say there is always more page below, and follow the canvas without a render of their own", async () => {
    const t = await open();
    // One screenful shown, and one more under it.
    expect(down(t)).toEqual({ top: "0%", height: "50%" });
    await t.canvas.draw(stroke("far", 1, { y: 2_390, height: 10 }));
    expect(down(t)).toEqual({ top: "0%", height: "20%" });
    await t.canvas.move({ scrollY: -1_800 });
    expect(down(t)).toEqual({ top: "60%", height: "20%" });
  });

  it("move on a page with nothing on it yet", async () => {
    const t = await open();
    await t.canvas.move({ scrollY: -1_800 });
    expect(down(t)).toEqual({ top: "60%", height: "20%" });
  });

  it("move the board when the thumb is dragged, or the bar pressed beside it", async () => {
    // jsdom has none, and testing-library then sends a plain Event that is nowhere on the screen.
    vi.stubGlobal("PointerEvent", MouseEvent);
    const t = await open();
    const bar = thumb(t, "y").parentElement!;
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({ width: 12, height: 600, top: 0, left: 988 } as DOMRect);
    vi.spyOn(thumb(t, "y"), "getBoundingClientRect").mockReturnValue({ top: 0, left: 988 } as DOMRect);
    thumb(t, "y").setPointerCapture = vi.fn();

    fireEvent.pointerDown(thumb(t, "y"), { button: 0, pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(thumb(t, "y"), { pointerId: 1, clientY: 250 });
    // The bar stood for 1,200 px of board over 600 px of screen: two for one.
    expect(t.canvas.state.scrollY).toBe(-300);
    fireEvent.pointerUp(thumb(t, "y"), { pointerId: 1 });

    fireEvent.pointerDown(bar, { button: 0, clientY: 590 });
    expect(t.canvas.state.scrollY).toBe(-300 - 0.9 * 600);
  });
});

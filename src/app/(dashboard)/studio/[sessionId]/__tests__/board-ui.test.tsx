import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, within } from "@testing-library/react";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

/** The board's frame: what is around the canvas, and what is kept off it. */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

const { Board } = await import("../Board");

const open = (props: Partial<Parameters<typeof Board>[0]> = {}, who = person("tutor")) =>
  sit(new Wire(), who, (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish {...props} />);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  new FakeRecord();
});

afterEach(() => {
  cleanup();
  // Before the clock is put back: a frame spy wraps the fake one.
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

/** The next animation frame, which is when the scrollbars are painted. */
const frame = () => advance(16);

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

  it("opens on graph paper on white, the page's paper, with no paper button of the screen's own", async () => {
    const t = await open();
    expect(t.canvas.props.gridModeEnabled).toBe(true);
    expect(t.canvas.state).toMatchObject({ viewBackgroundColor: "#ffffff" });
    expect(t.queryByRole("button", { name: "Grid" })).toBeNull();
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

  it("gives a student the board to look at, and a laser of their own: no pen, no pages to add", async () => {
    const s = await open({ canDraw: false }, person("student"));
    expect(s.canvas.props.viewModeEnabled).toBe(true);
    for (const name of ["Page", "Tag & templates"]) expect(s.queryByRole("button", { name })).toBeNull();
    expect(s.queryByRole("button", { name: /^Pen/ })).toBeNull();
    expect(s.canvas.props.gridModeEnabled).toBe(true);

    const laser = () => s.getByRole("button", { name: "Laser pointer" });
    // Its word from a phone held sideways up: a student's row has the room, and nothing else says what it is.
    expect(within(laser()).getByText("Laser")).toHaveClass("sm:inline");
    fireEvent.click(laser());
    expect(laser()).toHaveAttribute("aria-pressed", "true");
    // Their own: nothing changes on the board, which stays view-only.
    expect(s.canvas.state.activeTool.type).toBe("freedraw");
    expect(s.canvas.props.viewModeEnabled).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(laser()).toHaveAttribute("aria-pressed", "false");
  });

  it("gives somebody who may not send anything no laser", async () => {
    const watching = await open({ canDraw: false, canPublish: false }, person("student"));
    expect(watching.queryByRole("button", { name: "Laser pointer" })).toBeNull();
  });

  it("gives a parent sitting in no laser: they watch the lesson, as their token says", async () => {
    const parent = await open({ canDraw: false }, person("parent"));
    expect(parent.queryByRole("button", { name: "Laser pointer" })).toBeNull();
    // Unless the classroom says otherwise.
    const pointing = await open({ canDraw: false, canPoint: true }, person("parent", "parent-2"));
    expect(pointing.getByRole("button", { name: "Laser pointer" })).toBeInTheDocument();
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
    await frame();
    expect(down(t)).toEqual({ top: "0%", height: "20%" });
    await t.canvas.move({ scrollY: -1_800 });
    await frame();
    expect(down(t)).toEqual({ top: "60%", height: "20%" });
  });

  it("move on a page with nothing on it yet", async () => {
    const t = await open();
    await t.canvas.move({ scrollY: -1_800 });
    await frame();
    expect(down(t)).toEqual({ top: "60%", height: "20%" });
  });

  it("are painted once a frame, however many changes land in it", async () => {
    const t = await open();
    // The pen and the paper go on as the board opens, and that paint is due first.
    await frame();
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    for (const scrollY of [-300, -600, -900, -1_200, -1_800]) await t.canvas.move({ scrollY });
    expect(down(t)).toEqual({ top: "0%", height: "50%" });
    expect(frames).toHaveBeenCalledOnce();
    await frame();
    expect(down(t)).toEqual({ top: "60%", height: "20%" });
  });

  it("measure what is drawn once, not on every scroll, and again when a stroke grows where it is", async () => {
    const t = await open();
    let bottom = 2_390;
    let reads = 0;
    const far = stroke("far", 1, { height: 10 });
    Object.defineProperty(far, "y", { enumerable: true, get: () => ((reads += 1), bottom) });
    await t.canvas.draw(far);
    await advance(100);
    const measured = reads;
    for (const scrollY of [-300, -600, 0]) {
      await t.canvas.move({ scrollY });
      await frame();
    }
    expect(reads).toBe(measured);
    expect(down(t)).toEqual({ top: "0%", height: "20%" });

    // Excalidraw lengthens a stroke in the array it already handed over, and says so with the camera still.
    bottom = 5_390;
    await t.canvas.move({});
    await frame();
    expect(down(t)).toEqual({ top: "0%", height: "10%" });
  });

  it("paint nothing on a touch screen, where they are hidden", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    const t = await open();
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    await t.canvas.draw(stroke("far", 1, { y: 2_390, height: 10 }));
    await t.canvas.move({ scrollY: -1_800 });
    await frame();
    expect(down(t)).toEqual({ top: "", height: "" });
    expect(frames).not.toHaveBeenCalled();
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

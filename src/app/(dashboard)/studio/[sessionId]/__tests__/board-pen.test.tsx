import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, within } from "@testing-library/react";

import type { BoardElement } from "@/lib/studio/board";
import { NO_TAG, pagesFrame } from "@/lib/studio/pages";

import type { KeptPage } from "../save-board";
import { FakeRecord, Wire, advance, canvases, person, picture, sit, stroke } from "./fake-class";

/**
 * The tutor's pen box, and the paper the whole class writes on.
 *
 * A pen used to be Excalidraw's generic panel, six settings to a highlighter
 * and back. Graph paper was a button each screen had to itself, so the tutor
 * could be on graph paper while the class looked at plain.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
const actions = vi.hoisted(() => ({
  templates: [] as unknown[],
  paper: vi.fn(async (_paper: object) => undefined),
  save: vi.fn(async (_template: object) => ({ ok: true })),
}));
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  deleteTemplateAction: vi.fn(async () => ({ ok: true })),
  listTemplatesAction: vi.fn(async () => actions.templates),
  paperPageAction: actions.paper,
  saveTemplateAction: actions.save,
  syllabusSuggestionsAction: vi.fn(async () => []),
  tagPageAction: vi.fn(async () => undefined),
}));

const { Board } = await import("../Board");

const KEY = "ibgram.studio.pen";
const BLACK = "#1e1e1e";
const WHITE = "#ffffff";
const BLACKBOARD = "#254b38";

let wire: Wire;
let record: FakeRecord;
const tutor = () =>
  sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />);
const student = () =>
  sit(wire, person("student"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />);
type Seat = Awaited<ReturnType<typeof tutor>>;

/** The box, opened from its chip. */
const penBox = (t: Seat) => {
  if (!t.queryByRole("dialog")) fireEvent.click(t.getByRole("button", { name: /^Pen:/ }));
  return within(t.getByRole("dialog", { name: "Pen, ink and paper" }));
};
const group = (t: Seat, name: string) => within(penBox(t).getByRole("radiogroup", { name }));
const choose = async (t: Seat, name: string, option: string) => {
  fireEvent.click(group(t, name).getByRole("radio", { name: option }));
  await advance(100);
};

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  record = new FakeRecord();
  actions.templates = [];
  actions.paper.mockClear();
  actions.save.mockClear();
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  canvases.length = 0;
});

describe("the pen box", () => {
  it("puts a pen in hand in one click, and the highlighter, and back to the same ink", async () => {
    const t = await tutor();
    await act(async () => t.canvas.api.setActiveTool({ type: "selection" }));

    await choose(t, "Pens", "Marker");
    expect(t.canvas.state).toMatchObject({
      activeTool: { type: "freedraw" },
      currentItemStrokeColor: BLACK,
      currentItemStrokeWidth: 4,
      currentItemOpacity: 100,
    });

    await choose(t, "Ink", "Blue");
    await choose(t, "Pens", "Highlighter");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: "#fcc419", currentItemStrokeWidth: 8, currentItemOpacity: 35 });
    expect(t.getByRole("button", { name: "Pen: highlighter, width 8" })).toBeInTheDocument();

    await choose(t, "Pens", "Fine");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: "#1971c2", currentItemStrokeWidth: 1, currentItemOpacity: 100 });

    fireEvent.change(penBox(t).getByRole("slider", { name: "Width" }), { target: { value: "11" } });
    await advance(0);
    expect(t.canvas.state).toMatchObject({ currentItemStrokeWidth: 11 });
    expect(t.getByRole("button", { name: "Pen: blue ink, width 11" })).toBeInTheDocument();
    expect(penBox(t).getByText("Changes the next strokes, and any you have selected")).toBeInTheDocument();
  });

  it("restyles the strokes that are selected in one change Undo takes back, and the class sees it", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("a"), stroke("b"), stroke("c"));
    await advance(100);
    await act(async () => t.canvas.setState({ selectedElementIds: { a: true, b: true } } as never));
    const scene = vi.spyOn(t.canvas.api, "updateScene");

    await choose(t, "Ink", "Red");
    const undoable = scene.mock.calls
      .map(([update]) => update as { elements?: BoardElement[]; captureUpdate?: string })
      .filter(({ captureUpdate }) => captureUpdate === "IMMEDIATELY");
    expect(undoable).toHaveLength(1);
    expect(undoable[0]!.elements!.map(({ id, version, strokeColor }) => [id, version, strokeColor])).toEqual([
      ["a", 2, "#e03131"],
      ["b", 2, "#e03131"],
      ["c", 1, undefined],
    ]);
    expect(s.canvas.elements.map(({ id, strokeColor }) => [id, strokeColor])).toEqual([
      ["a", "#e03131"],
      ["b", "#e03131"],
      ["c", undefined],
    ]);

    fireEvent.change(penBox(t).getByRole("slider", { name: "Width" }), { target: { value: "9" } });
    await advance(100);
    expect(s.canvas.elements.map(({ id, strokeWidth }) => [id, strokeWidth])).toEqual([
      ["a", 9],
      ["b", 9],
      ["c", undefined],
    ]);
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: "#e03131", currentItemStrokeWidth: 9 });
  });

  it("leaves a selected picture as it is: one just put down stays selected, and the highlighter faded it for the class", async () => {
    const t = await tutor();
    const s = await student();
    const src = "/api/media/studio-board/class-1/file-pic-1234.png";
    await t.canvas.draw(stroke("a"), picture("pic", "file-pic-1234", { status: "saved", customData: { src } }));
    await advance(1_000);
    await act(async () => t.canvas.setState({ selectedElementIds: { pic: true } } as never));
    const scene = vi.spyOn(t.canvas.api, "updateScene");
    await choose(t, "Ink", "Red");
    expect(scene.mock.calls.filter(([update]) => (update as { captureUpdate?: string }).captureUpdate === "IMMEDIATELY")).toEqual([]);

    await act(async () => t.canvas.setState({ selectedElementIds: { a: true, pic: true } } as never));
    await choose(t, "Pens", "Highlighter");
    for (const canvas of [t.canvas, s.canvas]) {
      expect(canvas.elements.map(({ id, version, opacity }) => [id, version, opacity])).toEqual([
        ["a", 2, 35],
        ["pic", 1, undefined],
      ]);
    }
  });

  it("changes only the next strokes when nothing is selected", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    const scene = vi.spyOn(t.canvas.api, "updateScene");
    await choose(t, "Pens", "Thick");
    expect(scene.mock.calls.some(([update]) => update.elements)).toBe(false);
    expect(t.canvas.elements.map(({ strokeWidth }) => strokeWidth)).toEqual([undefined]);
  });

  it("is the pen this browser last held when the board opens", async () => {
    localStorage.setItem(KEY, JSON.stringify({ colour: "#2f9e44", width: 6, opacity: 100, ink: "#2f9e44" }));
    const t = await tutor();
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: "#2f9e44", currentItemStrokeWidth: 6, currentItemOpacity: 100 });
    expect(t.getByRole("button", { name: "Pen: green ink, width 6" })).toBeInTheDocument();

    await choose(t, "Pens", "Highlighter");
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ colour: "#fcc419", width: 8, opacity: 35, ink: "#2f9e44" });
    t.unmount();
    const again = await tutor();
    expect(again.canvas.state).toMatchObject({ currentItemStrokeColor: "#fcc419", currentItemStrokeWidth: 8, currentItemOpacity: 35 });
  });

  it("starts with Excalidraw's own pen when nothing readable is kept", async () => {
    localStorage.setItem(KEY, JSON.stringify({ colour: "url(evil)", width: 600, opacity: 100, ink: BLACK }));
    const t = await tutor();
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: BLACK, currentItemStrokeWidth: 2, currentItemOpacity: 100 });
  });

  it("shows what Excalidraw's own panel set for shapes, rather than what the box last said", async () => {
    const t = await tutor();
    await act(async () => t.canvas.setState({ currentItemStrokeColor: "#e03131", currentItemStrokeWidth: 4 } as never));
    expect(t.getByRole("button", { name: "Pen: red ink, width 4" })).toBeInTheDocument();
    expect(group(t, "Pens").getByRole("radio", { name: "Marker" })).toHaveAttribute("aria-checked", "true");
  });

  it("takes Excalidraw's own panel away while the pen is in hand, and leaves it for shapes and text", async () => {
    const t = await tutor();
    const frame = t.container.querySelector<HTMLElement>('[class*="selected-shape-actions"]')!;
    expect(frame).toContainElement(t.container.querySelector(".excalidraw") as HTMLElement);
    expect(frame).toHaveAttribute("data-pen");
    await act(async () => t.canvas.api.setActiveTool({ type: "rectangle" }));
    expect(frame).not.toHaveAttribute("data-pen");
  });

  it("works from the keyboard: in at the pen in hand, the arrows choose, Escape goes back to the chip", async () => {
    const t = await tutor();
    const chip = t.getByRole("button", { name: /^Pen:/ });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    const pens = group(t, "Pens");
    expect(document.activeElement).toBe(pens.getByRole("radio", { name: "Pen" }));
    // One Tab stop a group: the one chosen.
    expect(pens.getAllByRole("radio").map((radio) => radio.tabIndex)).toEqual([-1, 0, -1, -1, -1]);

    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(pens.getByRole("radio", { name: "Marker" }));
    expect(pens.getByRole("radio", { name: "Marker" })).toHaveAttribute("aria-checked", "true");
    await advance(0);
    expect(t.canvas.state).toMatchObject({ currentItemStrokeWidth: 4 });
    for (const key of ["ArrowLeft", "ArrowLeft", "ArrowUp"]) fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(pens.getByRole("radio", { name: "Highlighter" }));

    const room = vi.fn();
    window.addEventListener("keydown", room);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    window.removeEventListener("keydown", room);
    expect(t.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip);
    // Not heard by the classroom, whose Escape leaves the full board.
    expect(room).not.toHaveBeenCalled();
  });

  it("closes when the board is pressed, and the press still reaches it", async () => {
    const t = await tutor();
    penBox(t);
    const board = t.container.querySelector(".excalidraw")!;
    const reached = vi.fn();
    board.addEventListener("pointerdown", reached);
    fireEvent.pointerDown(board);
    expect(t.queryByRole("dialog")).toBeNull();
    expect(reached).toHaveBeenCalledOnce();
    penBox(t);
    fireEvent.pointerDown(group(t, "Ink").getByRole("radio", { name: "Red" }));
    expect(t.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("the paper", () => {
  it("is the tutor's choice on every screen, and goes in the class record", async () => {
    const t = await tutor();
    const s = await student();
    expect(s.queryByRole("button", { name: /^Pen:/ })).toBeNull();

    await choose(t, "Paper", "Plain");
    await choose(t, "Page colour", "Blackboard");
    for (const screen of [t, s]) {
      expect(screen.canvas.props.gridModeEnabled).toBe(false);
      expect(screen.canvas.state).toMatchObject({ viewBackgroundColor: BLACKBOARD });
    }
    expect(actions.paper).toHaveBeenLastCalledWith({ roomId: "room-1", pageId: "page-1", style: "plain", colour: "green" });
  });

  it("stays with its page on every screen, and a new page is on the paper of the one before", async () => {
    const t = await tutor();
    const s = await student();
    await choose(t, "Page colour", "Blackboard");
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    expect(s.canvas.state).toMatchObject({ viewBackgroundColor: BLACKBOARD });

    await choose(t, "Page colour", "Cream");
    await choose(t, "Paper", "Plain");
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);
    for (const screen of [t, s]) {
      expect(screen.canvas.state).toMatchObject({ viewBackgroundColor: BLACKBOARD });
      expect(screen.canvas.props.gridModeEnabled).toBe(true);
    }
    fireEvent.click(t.getByTitle("Next page ( ] )"));
    await advance(100);
    for (const screen of [t, s]) {
      expect(screen.canvas.state).toMatchObject({ viewBackgroundColor: "#fdf6e3" });
      expect(screen.canvas.props.gridModeEnabled).toBe(false);
    }
  });

  it("reaches somebody who arrives after it was chosen", async () => {
    const t = await tutor();
    await choose(t, "Page colour", "Black");
    const s = await student();
    await advance(100);
    expect(s.canvas.state).toMatchObject({ viewBackgroundColor: "#121212" });
  });

  it("reads a page from before pages had paper as graph paper on white", async () => {
    const t = await tutor();
    const s = await student();
    await choose(t, "Page colour", "Blackboard");
    const old = { id: "p-9", version: 1, versionNonce: 1, seq: 2, tag: NO_TAG, elements: [] };
    await wire.deliver("student-1", "pages", pagesFrame([old], "p-9"), "tutor-1");
    await advance(0);
    expect(s.canvas.state).toMatchObject({ viewBackgroundColor: WHITE });
    expect(s.canvas.props.gridModeEnabled).toBe(true);
  });

  it("comes back with the board for a tutor who reloads with nobody left to ask", async () => {
    record.pages = [{ pageId: "page-1", tag: NO_TAG, still: "s-1", paper: { style: "plain", colour: "black" } } as KeptPage];
    record.rows.set("s-1", [stroke("kept")]);
    const t = await tutor();
    await advance(2_000);
    expect(t.canvas.shown).toEqual(["kept"]);
    expect(t.canvas.state).toMatchObject({ viewBackgroundColor: "#121212" });
    expect(t.canvas.props.gridModeEnabled).toBe(false);
  });

  it("is saved with a template, and comes back with it", async () => {
    actions.templates = [
      { id: "t-1", name: "Chalk", tag: NO_TAG, paper: { style: "plain", colour: "green" }, elements: [], savedAt: 1 },
    ];
    const t = await tutor();
    const s = await student();
    fireEvent.keyDown(window, { key: "1", code: "Digit1", altKey: true });
    await advance(100);
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    for (const screen of [t, s]) expect(screen.canvas.state).toMatchObject({ viewBackgroundColor: BLACKBOARD });

    await choose(t, "Page colour", "Light blue");
    fireEvent.click(t.getByTitle("Tag this page and save templates"));
    fireEvent.change(t.getByLabelText("Name for this template"), { target: { value: "Sky" } });
    fireEvent.click(t.getByRole("button", { name: "Save this page" }));
    expect(actions.save).toHaveBeenCalledWith(expect.objectContaining({ name: "Sky", paper: { style: "plain", colour: "blue" } }));
  });
});

describe("ink on dark paper", () => {
  it("turns black ink white on a dark page and back on a light one, and leaves what is drawn", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("chalk", 1, { strokeColor: BLACK }));
    await choose(t, "Page colour", "Blackboard");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: WHITE });
    expect(t.getByRole("button", { name: "Pen: white ink, width 2" })).toBeInTheDocument();
    expect(t.canvas.elements.map(({ strokeColor }) => strokeColor)).toEqual([BLACK]);

    await choose(t, "Page colour", "Cream");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: BLACK });
  });

  it("puts white ink down when the tutor turns from a dark page to a light one", async () => {
    // The pen box this one was modelled on kept white ink after leaving the blackboard.
    const t = await tutor();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    await choose(t, "Page colour", "Black");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: WHITE });
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: BLACK, viewBackgroundColor: WHITE });
  });

  it("leaves an ink that was chosen, and white chosen on a dark page", async () => {
    const t = await tutor();
    await choose(t, "Ink", "Orange");
    await choose(t, "Page colour", "Blackboard");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: "#e8590c" });
    await choose(t, "Ink", "White");
    await choose(t, "Page colour", "Black");
    expect(t.canvas.state).toMatchObject({ currentItemStrokeColor: WHITE });
  });
});

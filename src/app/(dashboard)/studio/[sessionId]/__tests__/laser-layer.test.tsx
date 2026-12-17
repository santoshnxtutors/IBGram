import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { Room } from "livekit-client";

import { type BoardView, VIEW_TOPIC } from "@/lib/studio/board";

import { LaserLayer } from "../LaserLayer";
import { Wire, advance, person } from "./fake-class";
import { fakePaint } from "./fake-paint";

/**
 * Everybody's pointer and laser, over the board.
 *
 * One canvas painted from animation frames, so what is tested is what it
 * paints: where, in whose colour, for how long, and that it stops asking for
 * frames once there is nothing left to show.
 */

let wire: Wire;
let paint: ReturnType<typeof fakePaint>;
let camera: BoardView;
const api = { getAppState: () => camera };

/** Somebody at a board with the laser layer over it, and Excalidraw's own canvas under it. */
function seat({ on = false, onStop = vi.fn(), who = person("student") } = {}) {
  const room = wire.join(who) as unknown as Room;
  const openId = { current: "page-1" };
  const ui = (holding: boolean) => (
    <div>
      <canvas className="excalidraw__canvas interactive" />
      <LaserLayer room={room} api={api} openId={openId} on={holding} onStop={onStop} />
    </div>
  );
  const view = render(ui(on));
  const layer = view.container.querySelector<HTMLCanvasElement>("[data-laser]")!;
  layer.setPointerCapture = vi.fn();
  return {
    openId,
    layer,
    board: view.container.querySelector("canvas.interactive")!,
    hold: (holding: boolean) => view.rerender(ui(holding)),
  };
}

/** A pointer frame from somebody in the room, to student-1. */
const pointer = (from: string, frame: Record<string, unknown>) =>
  wire.deliver("student-1", VIEW_TOPIC, { pointer: { page: "page-1", x: 0, y: 0, ...frame } }, from);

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
  wire = new Wire();
  paint = fakePaint();
  camera = { scrollX: 0, scrollY: 0, zoom: { value: 1 }, width: 1_000, height: 600 };
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  // Before the clock is put back: the frame spy wraps the fake one.
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("somebody else's pointer", () => {
  it("is drawn where it is on the board at this screen's scroll and zoom, with a first name", async () => {
    wire.join({ ...person("tutor"), name: "Asha Rao" });
    const s = seat();
    camera = { ...camera, scrollX: -100, scrollY: -50, zoom: { value: 2 } };
    await pointer("tutor-1", { x: 150, y: 80, pts: [[150, 80]] });
    await advance(200);
    expect(paint.now(s.layer)).toMatchObject({ dots: [{ x: 100, y: 60, colour: "red" }], names: ["Asha"], lines: [] });
  });

  it("glides through the points between frames, and never runs ahead of the last", async () => {
    wire.join(person("tutor"));
    const s = seat();
    await pointer("tutor-1", { x: 40, pts: [[0, 0], [10, 0], [20, 0], [30, 0], [40, 0]] });
    await advance(300);
    const xs = paint.of(s.layer).map((painted) => painted.dots[0]!.x);
    expect(new Set(xs).size).toBeGreaterThan(3);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(Math.max(...xs)).toBe(40);
    expect(xs.at(-1)).toBe(40);
  });

  it("from a student shows only as a laser they are pointing, in a colour that is not the tutor's", async () => {
    wire.join(person("student", "student-2"));
    const s = seat();
    await pointer("student-2", { x: 10, y: 10 });
    await advance(200);
    expect(paint.of(s.layer)).toEqual([]);

    await pointer("student-2", { x: 10, y: 10, laser: true });
    await advance(200);
    expect(paint.now(s.layer)!.dots).toHaveLength(1);
    expect(paint.now(s.layer)!.dots[0]!.colour).not.toBe("red");
  });

  it("from a parent sitting in is never drawn, whatever their frame says: they watch the lesson", async () => {
    wire.join(person("parent"));
    const s = seat();
    await pointer("parent-1", { x: 10, y: 10, laser: true, down: true, pts: [[0, 0], [10, 10]] });
    await advance(200);
    expect(paint.of(s.layer)).toEqual([]);
  });

  it("leaves a trail while the laser is down, wide at the head, gone 0.8 s on, then goes itself and stops asking for frames", async () => {
    wire.join(person("tutor"));
    const s = seat();
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    await pointer("tutor-1", { x: 20, laser: true, down: true, pts: [[0, 0], [10, 0], [20, 0]] });
    await advance(200);
    const { lines } = paint.now(s.layer)!;
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => line.colour === "red")).toBe(true);
    expect(lines.at(-1)!.width).toBeGreaterThan(lines[0]!.width);

    await advance(1_000);
    expect(paint.now(s.layer)).toMatchObject({ lines: [], dots: [{ x: 20, y: 0 }] });

    await advance(3_000);
    expect(paint.now(s.layer)).toEqual({ dots: [], names: [], lines: [] });
    const asked = frames.mock.calls.length;
    await advance(1_000);
    expect(frames.mock.calls.length).toBe(asked);
  });

  it("goes at once when its owner leaves the room", async () => {
    wire.join(person("tutor"));
    const s = seat();
    await pointer("tutor-1", { x: 5, y: 5 });
    await advance(200);
    expect(paint.now(s.layer)!.dots).toHaveLength(1);
    await wire.leave("tutor-1");
    await advance(20);
    expect(paint.now(s.layer)!.dots).toEqual([]);
  });

  it("is not drawn on a page this screen is not on", async () => {
    wire.join(person("tutor"));
    const s = seat();
    await pointer("tutor-1", { page: "page-2", x: 5, y: 5 });
    await advance(200);
    expect(paint.of(s.layer)).toEqual([]);

    await pointer("tutor-1", { x: 5, y: 5 });
    await advance(200);
    expect(paint.now(s.layer)!.dots).toHaveLength(1);
    s.openId.current = "page-2";
    await advance(20);
    expect(paint.now(s.layer)!.dots).toEqual([]);
  });
});

describe("this seat's own laser", () => {
  beforeEach(() => {
    // jsdom has none, and testing-library then sends a plain Event that is nowhere on the screen.
    vi.stubGlobal("PointerEvent", MouseEvent);
  });

  it("takes the pointer only while it is in hand", () => {
    const s = seat();
    expect(s.layer.style.pointerEvents).toBe("none");
    s.hold(true);
    expect(s.layer.style).toMatchObject({ pointerEvents: "", cursor: "crosshair", touchAction: "none" });
  });

  it("is drawn at once as it is dragged, and sent lossy with every point, ending with the press let go", async () => {
    wire.join(person("tutor"));
    camera = { ...camera, scrollX: -100, zoom: { value: 2 } };
    const s = seat({ on: true });
    fireEvent.pointerDown(s.layer, { button: 0, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(s.layer, { buttons: 1, clientX: 320, clientY: 100 });
    fireEvent.pointerMove(s.layer, { buttons: 1, clientX: 340, clientY: 100 });
    await advance(16);
    // A trail straight away, and no dot or name: the cursor is already there.
    expect(paint.now(s.layer)).toMatchObject({ dots: [], names: [] });
    expect(paint.now(s.layer)!.lines.length).toBeGreaterThan(0);

    await advance(50);
    fireEvent.pointerUp(s.layer, { clientX: 350, clientY: 100 });
    const sent = wire.from("student-1", VIEW_TOPIC);
    expect(sent.map(({ reliable }) => reliable)).toEqual([false, false]);
    expect(sent[0]!.body.pointer).toEqual({
      page: "page-1",
      x: 270,
      y: 50,
      laser: true,
      down: true,
      pts: [[250, 50], [260, 50], [270, 50]],
    });
    expect(sent[1]!.body.pointer).toMatchObject({ x: 275, down: false, pts: [[275, 50]] });
  });

  it("ends a cancelled press where it was last seen, not where the cancel says", () => {
    const s = seat({ on: true });
    fireEvent.pointerDown(s.layer, { button: 0, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(s.layer, { buttons: 1, clientX: 320, clientY: 100 });
    fireEvent.pointerCancel(s.layer, { clientX: 0, clientY: 0 });
    const sent = wire.from("student-1", VIEW_TOPIC);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.pointer).toMatchObject({ x: 320, y: 100, down: false, pts: [[300, 100], [320, 100], [320, 100]] });
  });

  it("is put down with Escape, and a press cut short is let go for the room", async () => {
    const onStop = vi.fn();
    const s = seat({ on: true, onStop });
    fireEvent.pointerDown(s.layer, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledOnce();

    s.hold(false);
    expect(wire.from("student-1", VIEW_TOPIC).at(-1)!.body.pointer).toMatchObject({ down: false });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("answers Escape before the room does, so it does not also leave full screen, and leaves a text box's Escape alone", () => {
    const onStop = vi.fn();
    // The room's own listener is there first, as in the classroom: the laser is picked up later.
    const room = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
    window.addEventListener("keydown", room);
    seat({ on: true, onStop });
    try {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onStop).toHaveBeenCalledOnce();
      expect(room).toHaveLastReturnedWith(true);

      const box = document.body.appendChild(document.createElement("input"));
      fireEvent.keyDown(box, { key: "Escape" });
      expect(onStop).toHaveBeenCalledOnce();
      expect(room).toHaveLastReturnedWith(false);
      box.remove();
    } finally {
      window.removeEventListener("keydown", room);
    }
  });

  it("leaves the wheel to the board, so it still scrolls", () => {
    const s = seat({ on: true });
    const scrolled = vi.fn();
    s.board.addEventListener("wheel", (event) => scrolled((event as WheelEvent).deltaY));
    fireEvent.wheel(s.layer, { deltaY: 120 });
    expect(scrolled).toHaveBeenCalledWith(120);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import type { Room } from "livekit-client";

import { Annotate } from "../Annotate";
import { type Person, Wire, advance, person } from "./fake-class";
import { fakePaint } from "./fake-paint";

/**
 * Marks over a shared screen, on two screens of different shapes.
 *
 * The share is letterboxed to fit each stage, by a different amount on each,
 * and points used to be fractions of the whole stage: a tutor circling a line
 * of a past paper on a laptop circled somewhere else on a student's phone.
 */

type Box = { width: number; height: number };

let wire: Wire;
let paint: ReturnType<typeof fakePaint>;
/** What each ResizeObserver was told to call, so a test can resize a stage. */
let resized: Array<() => void>;

/** jsdom lays nothing out: a box at the top left of the page, this size. */
const at = (box: Box) => () => ({ left: 0, top: 0, x: 0, y: 0, right: box.width, bottom: box.height, ...box, toJSON() {} });

/**
 * Somebody watching a `picture`-sized share on a `stage`-sized stage, laid out
 * as `Classroom.tsx` lays it out: the video and the layer side by side.
 */
async function watch(who: Person, stage: Box, picture: Box) {
  const room = wire.join(who) as unknown as Room;
  const view = render(
    <div className="relative">
      <video style={{ objectFit: "contain" }} />
      <Annotate room={room} canAnnotate />
    </div>,
  );
  const video = view.container.querySelector("video")!;
  const canvas = view.container.querySelector("canvas")!;
  video.getBoundingClientRect = at(stage) as never;
  canvas.parentElement!.getBoundingClientRect = at(stage) as never;
  // Where the canvas is put, read back from its own style.
  canvas.getBoundingClientRect = (() => {
    const px = (value: string) => parseFloat(value) || 0;
    const { left, top, width, height } = canvas.style;
    return { ...at({ width: px(width), height: px(height) })(), left: px(left), top: px(top) };
  }) as never;
  canvas.setPointerCapture = vi.fn();
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: picture.width },
    videoHeight: { configurable: true, value: picture.height },
  });
  // The first frame of the share arrives.
  await act(async () => void fireEvent(video, new Event("resize")));
  return { canvas, video, ...within(view.container) };
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has none, and testing-library then sends a plain Event that is nowhere on the screen.
  vi.stubGlobal("PointerEvent", MouseEvent);
  resized = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  wire = new Wire();
  paint = fakePaint();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("annotating a letterboxed share", () => {
  it("lays the canvas over the picture alone, so a mark lands on the same spot of it on both screens", async () => {
    // A 4:3 share: bars at the sides of the tutor's wide stage, top and bottom on the student's tall one.
    const tutor = await watch(person("tutor"), { width: 1_000, height: 600 }, { width: 1_600, height: 1_200 });
    const student = await watch(person("student"), { width: 600, height: 800 }, { width: 1_600, height: 1_200 });

    expect(tutor.canvas.style).toMatchObject({ left: "100px", top: "0px", width: "800px", height: "600px" });
    expect(student.canvas.style).toMatchObject({ left: "0px", top: "175px", width: "600px", height: "450px" });
    expect([student.canvas.width, student.canvas.height]).toEqual([600, 450]);

    // A line across the middle of the picture, from a quarter of the way in to three quarters.
    fireEvent.click(tutor.getByRole("button", { name: "Draw on this" }));
    fireEvent.pointerDown(tutor.canvas, { clientX: 100 + 200, clientY: 300 });
    fireEvent.pointerMove(tutor.canvas, { clientX: 100 + 600, clientY: 300 });
    fireEvent.pointerUp(tutor.canvas, { clientX: 100 + 600, clientY: 300 });
    await advance(0);

    expect(wire.from("tutor-1", "annotate").at(-1)!.body.points).toEqual([
      [0.25, 0.5],
      [0.75, 0.5],
    ]);
    // The same quarter and three quarters of the student's smaller picture, halfway down it.
    expect(paint.now(student.canvas)!.lines.map(({ from, to }) => [from, to])).toEqual([
      [
        [150, 225],
        [450, 225],
      ],
    ]);
  });

  it("keeps the stroke being drawn when the stage changes size under the pen, and repaints nothing for a size that did not change", async () => {
    const tutor = await watch(person("tutor"), { width: 1_000, height: 600 }, { width: 1_600, height: 1_200 });
    fireEvent.click(tutor.getByRole("button", { name: "Draw on this" }));
    fireEvent.pointerDown(tutor.canvas, { clientX: 100 + 200, clientY: 300 });
    fireEvent.pointerMove(tutor.canvas, { clientX: 100 + 400, clientY: 300 });
    fireEvent.pointerMove(tutor.canvas, { clientX: 100 + 600, clientY: 300 });
    expect(paint.now(tutor.canvas)!.lines).toHaveLength(2);

    // The video says `resize` again for a picture of the same size, as a simulcast layer change does.
    const paints = paint.of(tutor.canvas).length;
    await act(async () => void fireEvent(tutor.video, new Event("resize")));
    expect(paint.of(tutor.canvas)).toHaveLength(paints);

    // The stage really changes size under the pen (a panel opening, the window resized): a pixel off each side.
    tutor.video.getBoundingClientRect = (() => ({ ...at({ width: 998, height: 598 })(), left: 1, top: 1, x: 1, y: 1 })) as never;
    await act(async () => resized.forEach((measure) => measure()));

    expect(tutor.canvas.style).toMatchObject({ left: "101px", top: "1px", width: "797px", height: "598px" });
    // Both segments drawn so far are still on the canvas, at its new size.
    expect(paint.now(tutor.canvas)!.lines.map(({ to }) => to)).toEqual([
      [398.5, 299],
      [597.75, 299],
    ]);
  });

  it("follows the picture when the stage changes shape", async () => {
    const student = await watch(person("student"), { width: 600, height: 800 }, { width: 1_600, height: 1_200 });

    // The window is widened: the bars move from top and bottom to the sides.
    const wider = at({ width: 1_000, height: 600 }) as never;
    student.video.getBoundingClientRect = wider;
    student.canvas.parentElement!.getBoundingClientRect = wider;
    await act(async () => resized.forEach((measure) => measure()));

    expect(student.canvas.style).toMatchObject({ left: "100px", top: "0px", width: "800px", height: "600px" });
  });
});

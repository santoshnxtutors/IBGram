import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";

import { VIEW_TOPIC } from "@/lib/studio/board";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";
import { fakePaint } from "./fake-paint";

/**
 * Seeing what the tutor sees.
 *
 * The board has no edges, so a tutor who scrolled down to write went on
 * teaching on a part of the page no student had on screen. What must not
 * happen in return is a screen dragged out of the hands of a student who is
 * looking at something.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

const { Board } = await import("../Board");

let wire: Wire;
let paint: ReturnType<typeof fakePaint>;
type Screen = Parameters<typeof sit>[3];
const tutor = (screen?: Screen) =>
  sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />, screen);
const student = (screen?: Screen, identity = "student-1") =>
  sit(
    wire,
    person("student", identity),
    (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />,
    screen,
  );
type Seat = Awaited<ReturnType<typeof student>>;

/** A student turning the wheel over their own board. */
async function scrollTo(seat: Seat, scrollY: number) {
  fireEvent.wheel(seat.container.querySelector(".excalidraw")!);
  await seat.canvas.move({ scrollY });
}
const pill = (seat: Seat) => seat.queryByRole("button", { name: "Follow your tutor" });
/** The tutor's camera has stopped, been said once more, and every board following it has glided there. */
const still = () => advance(400);
/** The canvas the pointers and lasers are painted on. */
const overlay = (seat: Seat) => seat.container.querySelector("[data-laser]");
/** What the tutor's board has told the whole class about where it is. */
const views = () => wire.from("tutor-1", VIEW_TOPIC).filter(({ body, to }) => body.view && !to);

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
  new FakeRecord();
  paint = fakePaint();
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

describe("a student's board", () => {
  it("glides to where the tutor's is, at the size that shows the same part of the page", async () => {
    const t = await tutor();
    const s = await student({ width: 500, height: 300 });
    await t.canvas.move({ scrollX: -200, scrollY: -1_000 });
    await advance(100);
    // On its way, neither left behind nor jumped there.
    expect(s.canvas.state.scrollY).toBeLessThan(0);
    expect(s.canvas.state.scrollY).toBeGreaterThan(-1_000);
    await still();
    expect(s.canvas.state).toMatchObject({ scrollX: -200, scrollY: -1_000, zoom: { value: 0.5 } });
    expect(pill(s)).toBeNull();
  });

  it("jumps there for somebody who has asked for less motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -1_000 });
    await advance(60);
    expect(s.canvas.state.scrollY).toBe(-1_000);
  });

  it("lands there on arriving late, though the tutor has not moved since", async () => {
    const t = await tutor();
    await t.canvas.move({ scrollY: -3_000 });
    await advance(100);
    const s = await student();
    expect(s.canvas.state.scrollY).toBe(-3_000);
  });

  it("stays readable on a phone, and moves along with the writing", async () => {
    const t = await tutor();
    const s = await student({ width: 360, height: 400 });
    await t.canvas.move({ scrollX: 0, scrollY: -100 });
    await still();
    // All of the tutor's 1,000 px would be a third of the size; half is the floor, so 720 of them show.
    expect(s.canvas.state).toMatchObject({ scrollX: -0, zoom: { value: 0.5 } });

    // The pen passing over moves nothing; writing at the right-hand side does.
    await t.canvas.point(980, 300);
    await advance(50);
    expect(s.canvas.state.scrollX).toBeCloseTo(0);
    await t.canvas.point(980, 300, { button: "down" });
    await still();
    expect(s.canvas.state.scrollX).toBe(-280);
  });

  it("is left alone once its owner scrolls it, until they ask for the tutor back", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await still();
    await scrollTo(s, -900);
    await t.canvas.move({ scrollY: -200 });
    await still();
    expect(s.canvas.state.scrollY).toBe(-900);

    fireEvent.click(pill(s)!);
    await still();
    expect(s.canvas.state.scrollY).toBe(-200);
    expect(pill(s)).toBeNull();
    await t.canvas.move({ scrollY: -300 });
    await still();
    expect(s.canvas.state.scrollY).toBe(-300);
  });

  it("goes along again when the tutor turns the page, wherever its owner had got to", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await still();
    await scrollTo(s, -900);
    expect(pill(s)).not.toBeNull();

    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    expect(pill(s)).toBeNull();
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    await t.canvas.move({ scrollY: -250 });
    await still();
    expect(s.canvas.state.scrollY).toBe(-250);
  });

  it("can look back at an earlier page, and one press returns to the tutor's", async () => {
    const t = await tutor();
    const s = await student();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    fireEvent.click(s.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);
    await t.canvas.draw(stroke("on-2"));
    await t.canvas.move({ scrollY: -50 });
    await advance(100);
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 1, untagged");

    fireEvent.click(pill(s)!);
    await advance(0);
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    expect(s.canvas.shown).toEqual(["on-2"]);
    expect(s.canvas.state.scrollY).toBe(-50);
  });

  it("is not steered by another student, not even with a laser held at the edge of its screen", async () => {
    const t = await tutor();
    const s = await student();
    await student(undefined, "student-2");
    await t.canvas.move({ scrollY: -100 });
    await still();
    const view = { page: "page-1", x: 0, y: 9_000, width: 1_000, height: 600, zoom: 1 };
    await wire.deliver("student-1", VIEW_TOPIC, { view }, "student-2");
    await wire.deliver("student-1", VIEW_TOPIC, "not json", "tutor-1");
    // From the tutor, this would bring a phone along with the writing.
    const laser = { page: "page-1", x: 990, y: 690, laser: true, down: true };
    await wire.deliver("student-1", VIEW_TOPIC, { pointer: laser }, "student-2");
    await still();
    expect(s.canvas.state.scrollY).toBe(-100);
  });

  it("does not let a late frame drag it back to where the tutor was", async () => {
    wire.join(person("tutor"));
    const s = await student();
    const view = (y: number, tab: string, seq: number) => ({
      view: { page: "page-1", x: 0, y, width: 1_000, height: 600, zoom: 1, tab, seq },
    });
    await wire.deliver("student-1", VIEW_TOPIC, view(500, "tab-a", 10), "tutor-1");
    await still();
    expect(s.canvas.state.scrollY).toBe(-500);
    // Sent before the last, overtaken on the lossy channel.
    await wire.deliver("student-1", VIEW_TOPIC, view(300, "tab-a", 9), "tutor-1");
    await still();
    expect(s.canvas.state.scrollY).toBe(-500);
    // A tab opened since, when the tutor reloaded, counts from the start again.
    await wire.deliver("student-1", VIEW_TOPIC, view(700, "tab-b", 1), "tutor-1");
    await still();
    expect(s.canvas.state.scrollY).toBe(-700);
  });

  it("stops following when the tutor has gone", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await still();
    await scrollTo(s, -900);
    t.unmount();
    await wire.leave("tutor-1");
    expect(pill(s)).toBeNull();
  });
});

describe("the tutor's pointer", () => {
  it("shows on the class's boards with their name, as a laser when it is one, and goes when it stops", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.point(120, 80);
    await advance(200);
    expect(paint.now(overlay(s))).toMatchObject({ dots: [{ x: 120, y: 80, colour: "red" }], names: ["tutor-1"], lines: [] });

    await t.canvas.point(130, 90, { tool: "laser", button: "down" });
    await t.canvas.point(150, 90, { tool: "laser", button: "down" });
    await advance(200);
    expect(paint.now(overlay(s))!.dots).toEqual([{ x: 150, y: 90, colour: "red" }]);
    expect(paint.now(overlay(s))!.lines.length).toBeGreaterThan(0);

    await advance(4_000);
    expect(paint.now(overlay(s))).toMatchObject({ dots: [], lines: [] });
  });

  it("is not drawn over another page", async () => {
    const t = await tutor();
    const s = await student();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    fireEvent.click(s.getByRole("tab", { name: "Page 1, untagged" }));
    await t.canvas.point(120, 80);
    await advance(200);
    expect(paint.now(overlay(s))?.dots ?? []).toEqual([]);
  });

  it("costs a frame every 50 ms at the most, lossy, with every point, and none at all from a student", async () => {
    const t = await tutor();
    const s = await student();
    for (let at = 0; at < 50; at += 1) {
      await t.canvas.point(at, at);
      await s.canvas.point(at, at);
      await advance(10);
    }
    await advance(50);
    const pointers = wire.from("tutor-1", VIEW_TOPIC).filter(({ body }) => body.pointer);
    expect(pointers.length).toBeGreaterThan(5);
    expect(pointers.length).toBeLessThanOrEqual(12);
    expect(pointers.every(({ reliable }) => reliable === false)).toBe(true);
    // Every point the pointer passed through, not one in five.
    expect(pointers.flatMap(({ body }) => body.pointer.pts)).toEqual(Array.from({ length: 50 }, (_, at) => [at, at]));
    expect(wire.from("student-1", VIEW_TOPIC)).toEqual([]);
  });
});

describe("a student's laser", () => {
  beforeEach(() => {
    // jsdom has none, and testing-library then sends a plain Event that is nowhere on the screen.
    vi.stubGlobal("PointerEvent", MouseEvent);
  });

  it("is seen on the tutor's board and the class's, and moves nobody's screen, its own included", async () => {
    const t = await tutor();
    const s = await student();
    const other = await student(undefined, "student-2");
    await t.canvas.move({ scrollY: -100 });
    await still();

    fireEvent.click(s.getByRole("button", { name: "Laser pointer" }));
    const layer = overlay(s) as HTMLCanvasElement;
    layer.setPointerCapture = vi.fn();
    // Held down at the very edge of the screen, where the tutor's pen would bring a phone along.
    fireEvent.pointerDown(layer, { button: 0, clientX: 500, clientY: 590 });
    fireEvent.pointerMove(layer, { buttons: 1, clientX: 995, clientY: 595 });
    await advance(60);
    fireEvent.pointerUp(layer, { clientX: 995, clientY: 595 });
    await advance(200);

    expect(paint.now(overlay(t))!.dots).toHaveLength(1);
    expect(paint.now(overlay(other))!.dots).toHaveLength(1);
    const sent = wire.from("student-1", VIEW_TOPIC);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(({ body, reliable }) => body.pointer?.laser === true && reliable === false)).toBe(true);
    for (const seat of [t, s, other]) expect(seat.canvas.state.scrollY).toBe(-100);

    // Pointing is not looking elsewhere: the screen still goes where the tutor's does.
    await t.canvas.move({ scrollY: -300 });
    await still();
    expect(s.canvas.state.scrollY).toBe(-300);
    expect(pill(s)).toBeNull();
  });
});

describe("the tutor's board", () => {
  it("says where it is only when that changes, and never from behind another tab", async () => {
    const t = await tutor();
    await student();
    await t.canvas.move({ scrollY: -100 });
    await still();
    const before = views().length;
    await t.canvas.draw(stroke("a"));
    await advance(1_000);
    expect(views().length).toBe(before);

    await t.canvas.move({ width: 0, height: 0, scrollY: 0 });
    await advance(1_000);
    expect(views().length).toBe(before);
  });

  it("sends a moving camera lossy, and once more on the reliable channel where it stops", async () => {
    const t = await tutor();
    await student();
    // The board's first word to the class is a page it has not heard of, so it goes reliably.
    await t.canvas.move({ scrollY: -50 });
    await advance(60);
    expect(views().map(({ reliable }) => reliable)).toEqual([true]);
    await still();
    const before = views().length;
    await t.canvas.move({ scrollY: -100 });
    await advance(60);
    await t.canvas.move({ scrollY: -200 });
    await advance(60);
    expect(views().slice(before).map(({ reliable }) => reliable)).toEqual([false, false]);

    await still();
    const sent = views().slice(before);
    expect(sent.map(({ reliable }) => reliable)).toEqual([false, false, true]);
    expect(sent.at(-1)!.body.view).toMatchObject({ page: "page-1", y: 200 });
    // One tab, counting up: a frame overtaken on the way is known for an old one.
    expect(new Set(sent.map(({ body }) => body.view.tab)).size).toBe(1);
    const order = sent.map(({ body }) => body.view.seq);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });

  it("says reliably where it stopped even when that is where it last stopped: the frame coming back may be the one lost", async () => {
    const t = await tutor();
    await student();
    await t.canvas.move({ scrollY: -100 });
    await still();
    const before = views().length;
    // A pinch into a diagram and straight back to the fitted view, inside one settle.
    await t.canvas.move({ scrollY: -600 });
    await advance(60);
    await t.canvas.move({ scrollY: -100 });
    await advance(60);
    await still();
    const sent = views().slice(before);
    expect(sent.map(({ reliable }) => reliable)).toEqual([false, false, true]);
    expect(sent.at(-1)!.body.view).toMatchObject({ page: "page-1", y: 100 });
  });

  it("turns a page on the reliable channel", async () => {
    const t = await tutor();
    await student();
    await still();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    const turn = views().at(-1)!;
    expect(turn.body.view.page).not.toBe("page-1");
    expect(turn.reliable).toBe(true);
  });
});

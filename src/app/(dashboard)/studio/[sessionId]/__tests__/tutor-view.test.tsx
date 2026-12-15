import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";

import { VIEW_TOPIC } from "@/lib/studio/board";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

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

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  new FakeRecord();
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

describe("a student's board", () => {
  it("sits where the tutor's does, at the size that shows the same part of the page", async () => {
    const t = await tutor();
    const s = await student({ width: 500, height: 300 });
    await t.canvas.move({ scrollX: -200, scrollY: -1_000 });
    await advance(100);
    expect(s.canvas.state).toMatchObject({ scrollX: -200, scrollY: -1_000, zoom: { value: 0.5 } });
    expect(pill(s)).toBeNull();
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
    await advance(100);
    // All of the tutor's 1,000 px would be a third of the size; half is the floor, so 720 of them show.
    expect(s.canvas.state).toMatchObject({ scrollX: -0, zoom: { value: 0.5 } });

    // The pen passing over moves nothing; writing at the right-hand side does.
    await t.canvas.point(980, 300);
    await advance(50);
    expect(s.canvas.state.scrollX).toBeCloseTo(0);
    await t.canvas.point(980, 300, { button: "down" });
    await advance(50);
    expect(s.canvas.state.scrollX).toBe(-280);
  });

  it("is left alone once its owner scrolls it, until they ask for the tutor back", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await advance(100);
    await scrollTo(s, -900);
    await t.canvas.move({ scrollY: -200 });
    await advance(100);
    expect(s.canvas.state.scrollY).toBe(-900);

    fireEvent.click(pill(s)!);
    await advance(0);
    expect(s.canvas.state.scrollY).toBe(-200);
    expect(pill(s)).toBeNull();
    await t.canvas.move({ scrollY: -300 });
    await advance(100);
    expect(s.canvas.state.scrollY).toBe(-300);
  });

  it("goes along again when the tutor turns the page, wherever its owner had got to", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await advance(100);
    await scrollTo(s, -900);
    expect(pill(s)).not.toBeNull();

    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    expect(pill(s)).toBeNull();
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    await t.canvas.move({ scrollY: -250 });
    await advance(100);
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

  it("is not steered by another student", async () => {
    const t = await tutor();
    const s = await student();
    await student(undefined, "student-2");
    await t.canvas.move({ scrollY: -100 });
    await advance(100);
    const view = { page: "page-1", x: 0, y: 9_000, width: 1_000, height: 600, zoom: 1 };
    await wire.deliver("student-1", VIEW_TOPIC, { view }, "student-2");
    await wire.deliver("student-1", VIEW_TOPIC, "not json", "tutor-1");
    expect(s.canvas.state.scrollY).toBe(-100);
  });

  it("stops following when the tutor has gone", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.move({ scrollY: -100 });
    await advance(100);
    await scrollTo(s, -900);
    t.unmount();
    await wire.leave("tutor-1");
    expect(pill(s)).toBeNull();
  });
});

describe("the tutor's pointer", () => {
  const cursor = (seat: Seat) => seat.canvas.state.collaborators.get("tutor");

  it("shows on the class's boards, as a laser when it is one, and goes when it stops", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.point(120, 80);
    await advance(50);
    expect(cursor(s)).toMatchObject({ username: "tutor-1", button: "up", pointer: { x: 120, y: 80, tool: "pointer" } });
    await t.canvas.point(130, 90, { tool: "laser", button: "down" });
    await advance(50);
    expect(cursor(s)).toMatchObject({ button: "down", pointer: { x: 130, y: 90, tool: "laser" } });

    await advance(4_000);
    expect(cursor(s)).toBeUndefined();
  });

  it("is not drawn over another page", async () => {
    const t = await tutor();
    const s = await student();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    fireEvent.click(s.getByRole("tab", { name: "Page 1, untagged" }));
    await t.canvas.point(120, 80);
    await advance(50);
    expect(cursor(s)).toBeUndefined();
  });

  it("costs a frame every 50 ms at the most, lossy, and none at all from a student", async () => {
    const t = await tutor();
    const s = await student();
    for (let at = 0; at < 50; at += 1) {
      await t.canvas.point(at, at);
      await s.canvas.point(at, at);
      await advance(10);
    }
    const pointers = wire.from("tutor-1", VIEW_TOPIC).filter(({ body }) => body.pointer);
    expect(pointers.length).toBeGreaterThan(5);
    expect(pointers.length).toBeLessThanOrEqual(11);
    expect(pointers.every(({ reliable }) => reliable === false)).toBe(true);
    expect(wire.from("student-1", VIEW_TOPIC)).toEqual([]);
  });
});

describe("the tutor's board", () => {
  it("says where it is only when that changes, and never from behind another tab", async () => {
    const t = await tutor();
    await student();
    await t.canvas.move({ scrollY: -100 });
    await advance(100);
    const views = () => wire.from("tutor-1", VIEW_TOPIC).filter(({ body, to }) => body.view && !to).length;
    const before = views();
    await t.canvas.draw(stroke("a"));
    await advance(1_000);
    expect(views()).toBe(before);

    await t.canvas.move({ width: 0, height: 0, scrollY: 0 });
    await advance(1_000);
    expect(views()).toBe(before);
  });
});

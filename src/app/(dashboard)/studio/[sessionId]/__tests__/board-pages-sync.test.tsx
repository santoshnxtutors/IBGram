import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { Room } from "livekit-client";

import { BOARD_TOPIC, type BoardElement } from "@/lib/studio/board";
import { pagesFrame } from "@/lib/studio/pages";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

/**
 * A board with more than one page, on two screens at once.
 *
 * Frames used to name no page, so a student with page 1 open drew the tutor's
 * page 2 on top of it. And what was put on the canvas to turn a page went under
 * the tutor's next Undo, which brought page 1's strokes onto page 2.
 */

/** The canvas is a megabyte, and arrives some time after the rail does. */
const canvas = vi.hoisted(() => {
  let arrives = () => {};
  const here = new Promise<void>((resolve) => {
    arrives = resolve;
  });
  return { here, arrives: () => arrives() };
});
vi.mock("@excalidraw/excalidraw", async () => {
  await canvas.here;
  return (await import("./fake-class")).excalidraw;
});
const saved = vi.hoisted(() => ({ templates: [] as unknown[], save: vi.fn(), remove: vi.fn(), tag: vi.fn() }));
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => saved.templates),
  syllabusSuggestionsAction: vi.fn(async () => []),
  saveTemplateAction: saved.save,
  deleteTemplateAction: saved.remove,
  tagPageAction: saved.tag,
}));

const { Board } = await import("../Board");

let wire: Wire;
const tutor = () => {
  canvas.arrives();
  return sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />);
};
const student = (identity = "student-1") => {
  canvas.arrives();
  return sit(wire, person("student", identity), (room) => (
    <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />
  ));
};

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  new FakeRecord();
  saved.templates = [];
  for (const action of [saved.save, saved.remove, saved.tag]) action.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

const AXES = { id: "t-1", name: "Axis pair", tag: { subject: "Maths AA HL", reference: "5.6" }, savedAt: 1 };

// First in this file, because the canvas arrives once.
describe("a board that is still loading", () => {
  it("puts a template dropped in meanwhile on the canvas when it comes, and on the class's", async () => {
    saved.templates = [{ ...AXES, elements: [stroke("axis")] }];
    const room = wire.join(person("tutor")) as unknown as Room;
    render(<Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />);
    await advance(0);
    fireEvent.keyDown(window, { key: "1", code: "Digit1", altKey: true });
    await advance(0);
    expect(canvases).toEqual([]);

    canvas.arrives();
    await vi.waitFor(async () => {
      await advance(10);
      expect(canvases).toHaveLength(1);
    });
    await advance(100);
    expect(canvases[0]!.shown).toHaveLength(1);
    const frames = wire.from("tutor-1", BOARD_TOPIC).filter(({ body }) => body.elements);
    expect(frames.map(({ body }) => (body.elements as BoardElement[]).map(({ id }) => id))).toEqual([canvases[0]!.shown]);
  });
});

describe("turning the page", () => {
  it("takes the class along, and each page keeps its own strokes on every screen", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("on-1"));
    await advance(100);
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    expect([t.canvas.shown, s.canvas.shown]).toEqual([[], []]);

    await t.canvas.draw(stroke("on-2"));
    await advance(100);
    expect(s.canvas.shown).toEqual(["on-2"]);

    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);
    expect([t.canvas.shown, s.canvas.shown]).toEqual([["on-1"], ["on-1"]]);
    fireEvent.click(t.getByTitle("Next page ( ] )"));
    await advance(100);
    expect([t.canvas.shown, s.canvas.shown]).toEqual([["on-2"], ["on-2"]]);
  });

  it("keeps the last stroke, finished in the moment before the turn, on the page it was drawn on", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("first"));
    await t.canvas.draw(stroke("last"));
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    expect(s.canvas.shown).toEqual([]);

    fireEvent.click(s.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(0);
    expect(s.canvas.shown).toEqual(["first", "last"]);
  });

  it("leaves nothing for Undo to bring over from the page before", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("on-1"));
    expect(t.canvas.clearHistory).not.toHaveBeenCalled();
    fireEvent.click(t.getByTitle("Add a blank page"));
    expect(t.canvas.clearHistory).toHaveBeenCalledTimes(1);
  });

  it("finds the place each page was left at", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("on-1"));
    await t.canvas.move({ scrollY: -2_400 });
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(0);
    expect(t.canvas.state.scrollY).toBe(0);
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(0);
    expect(t.canvas.state.scrollY).toBe(-2_400);
  });

  it("files strokes for a page that is not open here, and shows them when it is", async () => {
    await tutor();
    const s = await student();
    await wire.deliver("student-1", BOARD_TOPIC, { page: "p-9", elements: [stroke("on-9")] }, "tutor-1");
    expect(s.canvas.shown).toEqual([]);
    await wire.deliver("student-1", "pages", pagesFrame([{ ...blank("p-9"), seq: 2 }], "p-9"), "tutor-1");
    await advance(0);
    expect(s.canvas.shown).toEqual(["on-9"]);
  });
});

describe("who may change the pages", () => {
  it("is the tutor: a student's crafted rail reaches nobody's screen", async () => {
    const t = await tutor();
    const other = await student("student-2");
    await student("student-1");
    await advance(60_000);
    const forged = pagesFrame([{ ...blank("page-1"), version: 99, isDeleted: true }, blank("forged")], "forged");
    for (const victim of ["tutor-1", "student-2"]) await wire.deliver(victim, "pages", forged, "student-1");
    for (const screen of [t, other]) {
      expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Page 1, untagged"]);
    }
  });
});

describe("templates", () => {
  it("drops one in on its own page, which reaches the class with its strokes", async () => {
    saved.templates = [{ ...AXES, elements: [stroke("axis")] }];
    const t = await tutor();
    const s = await student();
    // Option and 1 on a Mac types a "¡": the key is told by where it is.
    fireEvent.keyDown(window, { key: "¡", code: "Digit1", altKey: true });
    await advance(100);

    expect(t.canvas.shown).toHaveLength(1);
    expect(s.canvas.shown).toEqual(t.canvas.shown);
    expect(s.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, tagged Maths AA HL · 5.6");
    const strokes = wire.from("tutor-1", BOARD_TOPIC).filter(({ body }) => body.elements);
    expect(strokes.map(({ body }) => (body.elements as BoardElement[]).length)).toEqual([1]);
  });

  it("says one was saved only when it was, and takes it off the list when it was not", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("axis"));
    fireEvent.click(t.getByTitle("Tag this page and save templates"));
    saved.save.mockResolvedValueOnce({ ok: false });
    fireEvent.change(t.getByLabelText("Name for this template"), { target: { value: "Axis pair" } });
    fireEvent.click(t.getByRole("button", { name: "Save this page" }));
    expect(t.queryByText(/Saved "Axis pair"/)).toBeNull();
    await advance(0);
    expect(t.getByRole("alert")).toHaveTextContent('"Axis pair" was not saved');
    expect(t.queryByRole("button", { name: /Insert template Axis pair/ })).toBeNull();

    fireEvent.change(t.getByLabelText("Name for this template"), { target: { value: "Axis pair" } });
    fireEvent.click(t.getByRole("button", { name: "Save this page" }));
    await advance(0);
    expect(t.getByText('Saved "Axis pair".')).toBeInTheDocument();
    expect(t.getByRole("button", { name: /Insert template Axis pair/ })).toBeInTheDocument();
  });

  it("opens the panel to say why a page could not be added, rather than do nothing", async () => {
    const t = await tutor();
    const rail = Array.from({ length: 50 }, (_, at) => ({ ...blank(`p-${at}`), seq: at + 2 }));
    // From this tutor's own last class-mate with the rail: the answer to their catch-up.
    await student();
    await wire.deliver("tutor-1", "pages", pagesFrame(rail.slice(0, 49), null), "student-1");
    fireEvent.click(t.getByTitle("Add a blank page"));
    expect(t.getByRole("alert")).toHaveTextContent(/as many pages as one lesson holds/);
  });
});

describe("the tag", () => {
  it("is said to be kept only when it is", async () => {
    const t = await tutor();
    fireEvent.click(t.getByTitle("Tag this page and save templates"));
    fireEvent.change(t.getByPlaceholderText("5.6 Integration"), { target: { value: "5.6" } });
    saved.tag.mockRejectedValueOnce(new Error("Failed to fetch"));
    fireEvent.click(t.getByRole("button", { name: "Tag page 1" }));
    await advance(0);
    expect(t.getByRole("alert")).toHaveTextContent(/not saved to the class record/);

    fireEvent.click(t.getByRole("button", { name: "Tag page 1" }));
    await advance(0);
    expect(t.getByText("Page 1 tagged.")).toBeInTheDocument();
    expect(t.queryByRole("alert")).toBeNull();
  });
});

function blank(id: string) {
  return { id, version: 1, versionNonce: 1, seq: 1, tag: { subject: "", reference: "" }, elements: [] };
}

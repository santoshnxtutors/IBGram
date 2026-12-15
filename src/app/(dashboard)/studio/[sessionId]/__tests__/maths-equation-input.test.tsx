import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import type { Graph } from "@/lib/studio/maths";

import { Wire, person } from "./fake-class";

/**
 * The maths board plotting through `EquationInput`, which it never used to.
 *
 * The audit found `EquationInput` with a caller count of zero: a symbol
 * palette, a caret-aware insert and a parse-per-keystroke preview, all built,
 * documented at length as the deliberate MathLive substitution, and rendered
 * nowhere. `MathsBoard` kept its own bare text field beside it. Nothing failed
 * — a dead component type-checks and lints perfectly, which is exactly why it
 * stayed dead for as long as it did.
 *
 * So these assertions are about the seam rather than about either file's
 * internals. They go through the board's own surface for each thing only the
 * palette can do, because a test that imported `EquationInput` directly would
 * have passed on the broken code too.
 *
 * The one piece of state that did NOT move is the five-curve limit: the input
 * cannot know how many curves exist. The old code let a tutor press Plot and
 * then told them off; the limit is now stated instead of discovered, and the
 * last case here is that the board says so rather than silently dropping the
 * click.
 */

/** What the fake JSXGraph board was asked to draw, oldest first. */
let created: { type: string; parents: unknown[] }[] = [];
let removed: unknown[] = [];
/** How many graphs have been put on a screen. */
let boards = 0;

vi.mock("jsxgraph", () => ({
  default: {
    JSXGraph: {
      /**
       * The real `initBoard` reads `document` and returns an imperative board.
       * Only the two methods `MathsBoard` calls are copied; the geometry is
       * JSXGraph's problem, and a plotted curve here is just the record that
       * `functiongraph` was called with a function the parser produced.
       */
      initBoard: () => {
        boards += 1;
        return {
          create: (type: string, parents: unknown[]) => {
            const object = { type, parents };
            created.push(object);
            return object;
          },
          removeObject: (object: unknown) => {
            removed.push(object);
          },
        };
      },
    },
  },
}));

const { MathsBoard } = await import("../MathsBoard");

let wire: Wire;

/** Let the dynamic `jsxgraph` chunk resolve, and whatever was sent arrive. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });

/** Somebody in the class, with the graph open or with its tab not opened yet. */
async function seat(who = person("tutor"), { canEdit = true, shown = true, on = wire } = {}) {
  const ui = (room: unknown, open: boolean) => <MathsBoard room={room as never} canEdit={canEdit} shown={open} />;
  const room = on.join(who);
  const view = render(ui(room, shown));
  await settle();
  const show = async (next: unknown, open: boolean) => {
    view.rerender(ui(next, open));
    await settle();
  };
  const sees = within(view.container);
  return {
    ...sees,
    open: () => show(room, true),
    /** A breakout is another room behind the same screen. */
    enter: (other: Wire) => show(other.join(who), true),
    plot: async (text: string) => {
      fireEvent.change(sees.getByRole("textbox", { name: "Equation" }), { target: { value: text } });
      fireEvent.click(sees.getByRole("button", { name: "Plot" }));
      await settle();
    },
  };
}

/** A graph from the other participant's browser, or from somebody pretending to be it. */
const deliver = (v: number, curves: unknown) => wire.deliver("tutor-1", "maths", { v, curves });

/** The graphs this browser published, newest last. */
const published = () => wire.from("tutor-1", "maths").map((frame) => frame.body as Graph);

const mount = (canEdit = true) => seat(person("tutor"), { canEdit });

const field = () => screen.getByRole("textbox", { name: "Equation" });
const plot = () => screen.getByRole("button", { name: "Plot" });

function type(text: string) {
  fireEvent.change(field(), { target: { value: text } });
}

beforeEach(() => {
  wire = new Wire();
  created = [];
  removed = [];
  boards = 0;
});

afterEach(cleanup);

describe("the maths board's equation entry", () => {
  it("is the palette, not a bare text field", async () => {
    await mount();

    // The palette is the whole reason `EquationInput` exists, and the board
    // rendering its own `<input>` is how it went missing. One symbol key and
    // one function key, by the accessible names `EquationInput` gives them.
    expect(screen.getByRole("button", { name: "pi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "sqrt" })).toBeInTheDocument();
  });

  it("plots what a palette key put in the field", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: "pi" }));
    expect(field()).toHaveValue("pi");

    fireEvent.click(plot());

    // Drawn locally, and sent to the other side: a maths tool only one person
    // can see is the thing this board exists not to be.
    expect(created.map((object) => object.type)).toEqual(["functiongraph"]);
    expect(published().at(-1)).toEqual({ v: 1, curves: [expect.objectContaining({ expression: "pi" })] });
  });

  it("hands JSXGraph a function from the parser, never the typed text", async () => {
    await mount();
    type("x^2");
    fireEvent.click(plot());

    // `compile` closes over a tree; `new Function("x", ...)` on text arriving
    // from another person's browser is the thing the parser was written to
    // avoid, so what lands here has to be callable and correct.
    const fn = created.at(-1)!.parents[0] as (x: number) => number;
    expect(typeof fn).toBe("function");
    expect(fn(3)).toBe(9);
  });

  it("shows how the parser grouped it, not what was typed", async () => {
    await mount();
    type("1/2x");

    // The single most useful thing the swap bought: `1/2x` is almost never
    // what the tutor meant, and the old field echoed it back unchanged.
    expect(screen.getByRole("status").textContent).toContain("1 / 2 · x");
  });

  it("refuses to plot an unparseable expression, in the parser's own words", async () => {
    await mount();
    type("sin(x");

    // An unclosed bracket is what the parser rejects most, and the message is
    // written for a sixteen-year-old. The old board replaced it with its own
    // wording only after the click; here the button cannot be pressed at all,
    // so the preview and the button can never disagree.
    expect(screen.getByRole("alert").textContent).toContain("sin( is not closed.");
    expect(plot()).toBeDisabled();

    fireEvent.click(plot());
    expect(created).toEqual([]);
    expect(wire.sent).toEqual([]);
  });

  it("clears the field once a curve is committed", async () => {
    await mount();
    type("2x");
    fireEvent.click(plot());

    // Not cosmetic: a field still holding `2x` reads as "that did not work".
    expect(field()).toHaveValue("");
  });

  it("states the five-curve limit instead of letting a sixth be attempted", async () => {
    await mount();
    await deliver(
      1,
      ["a", "b", "c", "d", "e"].map((key) => ({
        id: key,
        expression: "x",
        colour: "#2563eb",
      })),
    );

    expect(screen.getByRole("status").textContent).toContain("Five curves at a time is the limit");
    // The entry disappears rather than sitting there inert. An enabled Plot
    // button that does nothing is the dishonest version of the same state.
    expect(screen.queryByRole("textbox", { name: "Equation" })).toBeNull();
  });

  it("gives an observer no way in", async () => {
    await mount(false);

    expect(screen.queryByRole("textbox", { name: "Equation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Plot" })).toBeNull();
  });

  it("still draws a curve that arrived over the wire", async () => {
    await mount();
    await deliver(1, [{ id: "remote-1", expression: "sin(x)", colour: "#dc2626" }]);

    // The entry path is not the only path onto the board, and the remote one
    // is the unchecked one — it must keep working, and keep surviving a peer
    // that sends something the parser hates.
    expect(created.map((object) => object.type)).toEqual(["functiongraph"]);

    await deliver(2, [
      { id: "remote-1", expression: "sin(x)", colour: "#dc2626" },
      { id: "remote-bad", expression: "))", colour: "#059669" },
    ]);
    expect(created).toHaveLength(1);
  });

  it("gives a new curve a colour nobody is using", async () => {
    const tutor = await mount();
    for (const text of ["x", "2x", "3x"]) await tutor.plot(text);
    fireEvent.click(screen.getByRole("button", { name: "Remove x" }));
    await tutor.plot("4x");

    const { curves } = published().at(-1)!;
    expect(new Set(curves.map((curve) => curve.colour)).size).toBe(3);
    expect(removed).toHaveLength(1);
  });

  it("is not taken down by a curve that is not one", async () => {
    await mount();
    await deliver(1, [
      { id: "a", expression: { not: "text" }, colour: "#2563eb" },
      { id: "b", expression: "x", colour: "url(https://example.com/seen)" },
    ]);
    await wire.deliver("tutor-1", "maths", "not even json");

    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(field()).toBeInTheDocument();
  });
});

describe("a graph, for somebody who was not there when it was drawn", () => {
  it("reaches a student who arrives late, before they have opened the tab", async () => {
    const tutor = await seat();
    await tutor.plot("x^2");

    const student = await seat(person("student"), { shown: false });
    expect(student.getByText("x^2")).toBeInTheDocument();
    // JSXGraph is a megabyte, and they have not looked yet.
    expect(boards).toBe(1);

    await student.open();
    expect(boards).toBe(2);
    expect(created).toHaveLength(2);
  });

  it("reaches the class when the line that dropped as it was drawn comes back", async () => {
    const tutor = await seat();
    const student = await seat(person("student"));
    wire.drop("tutor-1");
    await tutor.plot("x^2");
    expect(student.queryByText("x^2")).toBeNull();

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await settle();
    expect(student.getByText("x^2")).toBeInTheDocument();
    expect(wire.refused).toBe(0);
  });

  it("keeps what the rest drew while one of them was away", async () => {
    const tutor = await seat();
    const student = await seat(person("student"));
    await tutor.plot("x");
    wire.drop("tutor-1");
    await student.plot("7x");

    // They come back holding the older graph, and say so. It must not win.
    await wire.back("tutor-1", RoomEvent.Connected);
    await settle();
    expect(student.getByText("7x")).toBeInTheDocument();
    expect(tutor.getByText("7x")).toBeInTheDocument();
  });

  it("goes into a breakout with the tutor, and gives way to what the group has drawn", async () => {
    const tutor = await seat();
    for (const text of ["x", "7x"]) await tutor.plot(text);

    const group = new Wire();
    await (await seat(person("student", "asha"), { on: group })).plot("9x");
    await tutor.enter(group);

    // One change against two, in a room the two were never made in.
    expect(tutor.getByText("9x")).toBeInTheDocument();
    expect(tutor.queryByText("7x")).toBeNull();
  });

  it("is the class's own again after a breakout, and what the tutor plots next reaches the class", async () => {
    const tutor = await seat();
    const student = await seat(person("student"), { canEdit: false });
    for (const text of ["x", "7x"]) await tutor.plot(text);

    await tutor.enter(new Wire());
    await tutor.plot("9x");
    await tutor.open();
    expect(tutor.queryByText("9x")).toBeNull();
    expect(tutor.getByText("7x")).toBeInTheDocument();

    await tutor.plot("x^2");
    expect(student.getByText("x^2")).toBeInTheDocument();
  });

  it("is never sent by somebody who may only watch", async () => {
    const tutor = await seat();
    await tutor.plot("x");
    const watcher = await seat(person("staff"), { canEdit: false });
    await seat(person("student"));

    expect(watcher.getByText("x")).toBeInTheDocument();
    expect(wire.from("staff-1", "maths")).toEqual([]);
  });
});

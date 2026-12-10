import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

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

vi.mock("jsxgraph", () => ({
  default: {
    JSXGraph: {
      /**
       * The real `initBoard` reads `document` and returns an imperative board.
       * Only the two methods `MathsBoard` calls are copied; the geometry is
       * JSXGraph's problem, and a plotted curve here is just the record that
       * `functiongraph` was called with a function the parser produced.
       */
      initBoard: () => ({
        create: (type: string, parents: unknown[]) => {
          const object = { type, parents };
          created.push(object);
          return object;
        },
        removeObject: (object: unknown) => {
          removed.push(object);
        },
      }),
    },
  },
}));

const { MathsBoard } = await import("../MathsBoard");

type Handler = (
  payload: Uint8Array,
  participant: unknown,
  kind: unknown,
  topic?: string,
) => void;

const handlers = new Set<Handler>();
const publishData = vi.fn(async () => {});

const room = {
  on: (event: string, handler: Handler) => {
    if (event === RoomEvent.DataReceived) handlers.add(handler);
  },
  off: (_event: string, handler: Handler) => {
    handlers.delete(handler);
  },
  localParticipant: { publishData },
};

type Curve = { id: string; expression: string; colour: string };

/** Deliver a curve list the way the other participant's browser does. */
async function deliver(curves: Curve[]) {
  await act(async () => {
    for (const handler of handlers) {
      handler(new TextEncoder().encode(JSON.stringify(curves)), undefined, undefined, "maths");
    }
  });
}

/** The curve lists this browser published, newest last. */
function published(): Curve[][] {
  return publishData.mock.calls.map(
    (call) => JSON.parse(new TextDecoder().decode(call[0] as Uint8Array)) as Curve[],
  );
}

async function mount(canEdit = true) {
  const view = render(<MathsBoard room={room as never} canEdit={canEdit} />);
  // Let the dynamic `jsxgraph` chunk resolve, the way `Board`'s test does.
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

const field = () => screen.getByRole("textbox", { name: "Equation" });
const plot = () => screen.getByRole("button", { name: "Plot" });

function type(text: string) {
  fireEvent.change(field(), { target: { value: text } });
}

beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
  created = [];
  removed = [];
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
    expect(published().at(-1)).toEqual([
      expect.objectContaining({ expression: "pi" }),
    ]);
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
    expect(publishData).not.toHaveBeenCalled();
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
    await deliver([{ id: "remote-1", expression: "sin(x)", colour: "#dc2626" }]);

    // The entry path is not the only path onto the board, and the remote one
    // is the unchecked one — it must keep working, and keep surviving a peer
    // that sends something the parser hates.
    expect(created.map((object) => object.type)).toEqual(["functiongraph"]);

    await deliver([
      { id: "remote-1", expression: "sin(x)", colour: "#dc2626" },
      { id: "remote-bad", expression: "))", colour: "#059669" },
    ]);
    expect(created).toHaveLength(1);
  });
});

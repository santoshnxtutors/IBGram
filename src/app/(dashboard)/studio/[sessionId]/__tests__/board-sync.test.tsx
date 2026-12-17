import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { BOARD_TOPIC, type BoardElement, MAX_MESSAGE_BYTES, compact } from "@/lib/studio/board";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

/**
 * One board on several screens, and the copy that is kept.
 *
 * A stroke that goes missing is silent: whoever drew it has it, and nobody else
 * knows there was one. So these seat a class and compare the screens, rather
 * than reading what one of them sent.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
  tagPageAction: vi.fn(async () => ({ ok: true })),
}));

const { Board } = await import("../Board");

let wire: Wire;
let record: FakeRecord;
const flushRef: { current: (() => Promise<void>) | null } = { current: null };

type Screen = Parameters<typeof sit>[3];
const tutor = (screen?: Screen) =>
  sit(
    wire,
    person("tutor"),
    (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish flushRef={flushRef} />,
    screen,
  );
const student = (identity = "student-1", screen?: Screen) =>
  sit(
    wire,
    person("student", identity),
    (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />,
    screen,
  );
const observer = () =>
  sit(wire, person("staff"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} />, {
    hidden: true,
  });

/** Board frames with strokes in them that somebody sent. */
const strokesFrom = (identity: string) => wire.from(identity, BOARD_TOPIC).filter(({ body }) => body.elements);

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  record = new FakeRecord();
});

afterEach(() => {
  cleanup();
  // LiveKit writes a send it refuses to the console, whatever catches it.
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

describe("live ink", () => {
  it("is on the class's boards as it is drawn, at twenty frames a second at most, and ends where the pen did", async () => {
    const t = await tutor();
    const s = await student();
    for (let version = 1; version <= 30; version += 1) {
      await t.canvas.draw(stroke("line", version));
      await advance(3);
    }
    await t.canvas.draw(stroke("line", 31));
    await advance(100);

    // About 100 ms of drawing: the first frame, then one for every 50 ms.
    expect(strokesFrom("tutor-1").length).toBeLessThanOrEqual(4);
    expect(s.canvas.elements).toEqual([expect.objectContaining({ id: "line", version: 31 })]);
  });

  it("sends a page too big for one packet as a stream, and goes on live after it", async () => {
    const t = await tutor();
    const s = await student();
    const points = Array.from({ length: 40 }, (_, at) => [at * 1.23456, at * 2.34567]);
    await t.canvas.draw(...Array.from({ length: 60 }, (_, at) => stroke(`s${at}`, 1, { points })));
    await advance(100);

    expect(s.canvas.shown).toHaveLength(60);
    expect(strokesFrom("tutor-1").map(({ stream }) => stream)).toEqual([true]);

    await t.canvas.draw(stroke("after"));
    await advance(2_000);
    expect(s.canvas.shown).toContain("after");
    expect(wire.sent.filter(({ stream, bytes }) => !stream && bytes > MAX_MESSAGE_BYTES)).toEqual([]);
  });

  it("is not echoed back by the screens it reaches", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("line"));
    await advance(1_000);

    expect(s.canvas.shown).toEqual(["line"]);
    expect(strokesFrom("student-1")).toEqual([]);
    expect(strokesFrom("tutor-1")).toHaveLength(1);
  });
});

describe("a stroke as it is drawn", () => {
  /** The stroke "pen" as Excalidraw holds it with the pen down, `n` points in, every number as long as a pointer gives it. */
  const pen = (n: number): BoardElement => {
    const points = Array.from({ length: n }, (_, at) => [at * 3.14159, Math.sin(at) * 20.123456]);
    return stroke("pen", n, {
      versionNonce: 7_000 + n,
      updated: 1_000 + n,
      width: (n - 1) * 3.14159,
      height: 40.123456,
      simulatePressure: false,
      lastCommittedPoint: null,
      points,
      pressures: points.map((_, at) => 0.5 + (at % 7) * 0.0123456),
    });
  };
  /** The pen lifted: the last point is committed, which is the stroke finished. */
  const lifted = (n: number): BoardElement => ({ ...pen(n), lastCommittedPoint: (pen(n).points as number[][]).at(-1) });
  /** A pen giving a point every 8 ms, as a 120 Hz one does. */
  const drawn = async (canvas: { draw: (element: BoardElement) => Promise<void> }, from: number, to: number) => {
    for (let n = from; n <= to; n += 1) {
      await canvas.draw(pen(n));
      await advance(8);
    }
  };

  it("reaches the class as its new points, thirty times a second, and ends exactly as the tutor's", async () => {
    const t = await tutor();
    const s = await student();
    await drawn(t.canvas, 1, 40);
    await advance(50);
    // Mid-stroke, what a whole frame would have given.
    expect(s.canvas.elements).toEqual([compact(pen(40))]);

    await t.canvas.draw(lifted(41));
    await advance(100);
    expect(s.canvas.elements).toEqual([compact(lifted(41))]);

    const sent = wire.from("tutor-1", BOARD_TOPIC).filter(({ body }) => body.elements || body.grow);
    const grew = sent.filter(({ body }) => body.grow);
    // Whole while it was a dot and when the pen lifted; in between, only what it gained.
    expect(sent.filter(({ body }) => body.elements)).toHaveLength(3);
    expect(grew.length).toBeGreaterThanOrEqual(7);
    expect(grew.every(({ body, bytes }) => !body.elements && bytes < 600)).toBe(true);
    // No faster than one every 33 ms over the 370 ms of drawing.
    expect(sent.length).toBeLessThanOrEqual(13);
  });

  it("reaches a student who missed its start whole, when the pen lifts", async () => {
    const t = await tutor();
    const s = await student();
    wire.drop("student-1");
    await drawn(t.canvas, 1, 10);
    await wire.back("student-1", RoomEvent.Reconnected);
    await drawn(t.canvas, 11, 30);
    await advance(50);
    // What arrived since follows on from nothing held here: none of it, rather than part of it wrong.
    expect(s.canvas.shown).toEqual([]);

    await t.canvas.draw(lifted(31));
    await advance(100);
    expect(s.canvas.elements).toEqual([compact(lifted(31))]);
  });
});

describe("a connection that comes and goes", () => {
  it("holds what is drawn before the room connects, and sends it when it does", async () => {
    const s = await student();
    const t = await tutor({ state: "connecting" });
    await t.canvas.draw(stroke("early"));
    await advance(500);
    expect(s.canvas.shown).toEqual([]);

    await wire.back("tutor-1", RoomEvent.Connected);
    await advance(100);
    expect(s.canvas.shown).toEqual(["early"]);
  });

  it("sends what the tutor drew while their line was down, though nothing more is drawn", async () => {
    const t = await tutor();
    const s = await student();
    wire.drop("tutor-1");
    await t.canvas.draw(stroke("held"));
    await advance(5_000);
    expect(s.canvas.shown).toEqual([]);

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await advance(100);
    expect(s.canvas.shown).toEqual(["held"]);
  });

  it("puts right a student who missed strokes and a rub-out while they were gone", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("a"), stroke("b"));
    await advance(100);
    expect(s.canvas.shown).toEqual(["a", "b"]);

    wire.drop("student-1");
    await t.canvas.erase("a");
    await t.canvas.draw(stroke("c"));
    await advance(1_000);
    await wire.back("student-1", RoomEvent.Connected);
    await advance(100);

    expect(s.canvas.shown).toEqual(["b", "c"]);
  });

  it("does not let an old copy that was overtaken bring back a stroke rubbed out since", async () => {
    // A big page travels as a stream, and the packet that erases part of it can land first.
    await tutor();
    const s = await student();
    const gone = { id: "a", version: 2, versionNonce: 1, isDeleted: true };
    await wire.deliver("student-1", BOARD_TOPIC, { page: "page-1", elements: [gone] }, "tutor-1");
    await wire.deliver("student-1", BOARD_TOPIC, { page: "page-1", elements: [stroke("a")] }, "tutor-1");
    expect(s.canvas.shown).toEqual([]);
  });
});

describe("arriving late", () => {
  it("brings every page, from the tutor and nobody else", async () => {
    const t = await tutor();
    await student();
    await t.canvas.draw(stroke("on-1"));
    await advance(100);
    fireEvent.click(t.getByTitle("Add a blank page"));
    await t.canvas.draw(stroke("on-2"));
    await advance(100);

    const late = await student("student-2");
    expect(late.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, untagged");
    expect(late.canvas.shown).toEqual(["on-2"]);
    fireEvent.click(late.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(0);
    expect(late.canvas.shown).toEqual(["on-1"]);

    // Five students answering at once is five boards down one phone.
    expect(strokesFrom("student-1")).toEqual([]);
    expect(strokesFrom("tutor-1").filter(({ to }) => to).every(({ to }) => to!.join() === "student-2")).toBe(true);
  });

  it("gives a tutor who reloads the board back from the student still holding it", async () => {
    const t = await tutor();
    await student();
    await t.canvas.draw(stroke("kept"));
    await advance(100);
    t.unmount();
    await wire.leave("tutor-1");

    const again = await tutor();
    expect(again.canvas.shown).toEqual(["kept"]);
    // And goes on drawing on it, for the same student.
    await again.canvas.draw(stroke("more"));
    await advance(100);
    expect(canvases[1]!.shown).toEqual(["kept", "more"]);
  });

  it("is answered by nobody whose seat may not send", async () => {
    const t = await tutor();
    await observer();
    await t.canvas.draw(stroke("a"));
    await advance(100);
    t.unmount();
    await wire.leave("tutor-1");
    await student();

    expect(wire.sent.filter(({ from }) => from === "staff-1")).toEqual([]);
  });
});

describe("whose strokes are drawn", () => {
  it("takes none from a student once this screen's own question has had its answer", async () => {
    const t = await tutor();
    const s = await student();
    const other = await student("student-2");
    await advance(60_000);

    const forged = JSON.stringify({ page: "page-1", elements: [stroke("forged")] });
    await act(async () => {
      await s.room.localParticipant.publishData(new TextEncoder().encode(forged), { topic: BOARD_TOPIC });
      await s.room.localParticipant.sendText(forged, { topic: BOARD_TOPIC });
    });
    await advance(0);

    expect(t.canvas.shown).toEqual([]);
    expect(other.canvas.shown).toEqual([]);
  });

  it("drops a packet it cannot read, and stays up", async () => {
    const t = await tutor();
    const s = await student();
    await wire.deliver("student-1", BOARD_TOPIC, "not json", "tutor-1");
    await wire.deliver("student-1", BOARD_TOPIC, { page: "page-1", elements: [{ id: "x" }, 7] }, "tutor-1");
    await t.canvas.draw(stroke("real"));
    await advance(100);
    expect(s.canvas.shown).toEqual(["real"]);
  });
});

describe("what is kept", () => {
  // At once, so a doubt pinned right after the first stroke has a board behind it.
  it("saves the first change at once, then at most every half a minute, and nothing for a scroll", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(100);
    expect(record.saved("page-1")).toEqual(["a"]);

    await advance(10_000);
    await t.canvas.draw(stroke("b"));
    await advance(19_000);
    expect(record.saves).toHaveLength(1);

    await advance(1_000);
    expect(record.saved("page-1")).toEqual(["a", "b"]);

    await t.canvas.move({ scrollY: -900 });
    await advance(60_000);
    expect(record.saves).toHaveLength(2);
  });

  it("is saved by the tutor's screen and no other", async () => {
    await student();
    await tutor();
    const s = canvases[0]!;
    await canvases[1]!.draw(stroke("a"));
    await advance(31_000);
    expect(s.shown).toEqual(["a"]);
    expect(record.saves).toHaveLength(1);
  });

  it("tries a refused save again, though nothing more is drawn", async () => {
    record.refuse = [500];
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(100);
    expect(record.saves).toEqual([]);

    await advance(31_000);
    expect(record.saved("page-1")).toEqual(["a"]);
    await advance(120_000);
    expect(record.saves).toHaveLength(1);
  });

  it("keeps each page in a row of its own, and the one being left at once", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("on-1"));
    await advance(0);
    // Within the half minute, so it waits: leaving the page sends it.
    await t.canvas.draw(stroke("then"));
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(0);
    expect(record.saves).toMatchObject([
      { page: "page-1", still: null },
      { page: "page-1", still: "still-1", final: true },
    ]);

    await t.canvas.draw(stroke("on-2"));
    await advance(31_000);
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await t.canvas.draw(stroke("more"));
    await advance(31_000);

    expect(record.saves.slice(2).map(({ still, elements }) => [still, elements.map(({ id }) => id)])).toEqual([
      [null, ["on-2"]],
      ["still-1", ["on-1", "then", "more"]],
    ]);
  });

  it("goes the moment the board is hidden, in a request that outlives the page", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(0);
    await t.canvas.draw(stroke("b"));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    visibility.mockRestore();
    await advance(0);
    expect(record.saves).toMatchObject([{ page: "page-1" }, { page: "page-1", final: true, keepalive: true }]);
  });

  it("waits for the browser to be idle before a timed save, and not before one that is final", async () => {
    const idle: (() => void)[] = [];
    let handles = 0;
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((run: () => void) => {
        idle.push(run);
        return (handles += 1);
      }),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(100);
    expect(record.saves).toEqual([]);
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 2_000 });
    await act(async () => idle.shift()!());
    expect(record.saved("page-1")).toEqual(["a"]);

    // The next is due, and waiting for a gap in the drawing, when the tab is hidden.
    await t.canvas.draw(stroke("b"));
    await advance(31_000);
    expect(idle).toHaveLength(1);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    visibility.mockRestore();
    await advance(0);
    expect(record.saves).toMatchObject([{ final: false }, { final: true, keepalive: true }]);
    // And the wait for a gap is called off.
    expect(cancelIdleCallback).toHaveBeenLastCalledWith(handles);
  });

  it("goes before the class is ended, which closes the door on it", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.draw(stroke("first"));
    await t.canvas.draw(stroke("last"));
    let flushed = false;
    void flushRef.current!().then(() => {
      flushed = true;
    });
    await advance(0);

    expect(flushed).toBe(true);
    expect(record.saved("page-1")).toEqual(["first", "last"]);
    // The last strokes reach the class too, though the 50 ms were not up.
    expect(s.canvas.shown).toEqual(["first", "last"]);
  });

  it("does not hold a tutor in the room on a line that has died", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(0);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await t.canvas.draw(stroke("b"));
    let flushed = false;
    void flushRef.current!().then(() => {
      flushed = true;
    });
    await advance(5_900);
    expect(flushed).toBe(false);
    await advance(200);
    expect(flushed).toBe(true);
  });

  it("says when a page is too full to keep, and does not go on trying", async () => {
    record.refuse = [413, 413];
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(31_000);
    expect(t.getByText(/too full to save/)).toBeInTheDocument();
    await advance(120_000);
    expect(record.refuse).toEqual([413]);
  });

  it("starts a new row when the old one was erased from under it", async () => {
    const t = await tutor();
    await t.canvas.draw(stroke("a"));
    await advance(31_000);
    record.refuse = [409];
    await t.canvas.draw(stroke("b"));
    await advance(31_000);
    await advance(31_000);
    expect(record.saves.map(({ still }) => still)).toEqual([null, null]);
  });
});

describe("the board of a class with nobody left holding it", () => {
  const keep = () => {
    record.pages = [
      { pageId: "page-1", tag: { subject: "Maths AA HL", reference: "5.6" }, still: "k1" },
      { pageId: "p-2", tag: { subject: "", reference: "" }, still: "k2" },
      { pageId: "p-3", tag: { subject: "", reference: "" } },
    ];
    record.rows.set("k1", [stroke("one")]);
    record.rows.set("k2", [stroke("two")]);
  };

  it("comes back page by page, the one the tutor was on first, and goes on saving into the same rows", async () => {
    keep();
    sessionStorage.setItem("ibgram.studio.page.room-1", "p-2");
    const t = await tutor();
    await advance(2_000);

    expect(t.canvas.shown).toEqual(["two"]);
    expect(record.reads.map((url) => new URL(url, "http://x").searchParams.get("still"))).toEqual([null, "k2", "k1"]);
    expect(t.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Page 1, tagged Maths AA HL · 5.6",
      "Page 2, untagged",
      "Page 3, untagged",
    ]);
    expect(t.getByText("Board restored from the last save.")).toBeInTheDocument();
    fireEvent.click(t.getByRole("tab", { name: /^Page 1/ }));
    await advance(0);
    expect(t.canvas.shown).toEqual(["one"]);

    await t.canvas.draw(stroke("more"));
    await advance(31_000);
    expect(record.saves.at(-1)).toMatchObject({ page: "page-1", still: "k1" });
    // The note is about a moment, and gets out of the way.
    expect(t.queryByText("Board restored from the last save.")).toBeNull();
  });

  it("goes on to a student who is back with nothing either", async () => {
    keep();
    const s = await student();
    await tutor();
    await advance(2_000);
    expect(s.canvas.shown).toEqual(["one"]);
    fireEvent.click(s.getByRole("tab", { name: "Page 2, untagged" }));
    await advance(0);
    expect(s.canvas.shown).toEqual(["two"]);
  });

  it("does not come back over what the room still had, or over what has been drawn since", async () => {
    keep();
    record.rows.set("k1", [stroke("one", 1)]);
    const t = await tutor();
    await t.canvas.draw(stroke("one", 2, { strokeColor: "red" }), stroke("new"));
    await advance(2_000);
    expect(t.canvas.shown).toEqual(["one", "new"]);
    expect(t.canvas.elements.find(({ id }) => id === "one")).toMatchObject({ version: 2, strokeColor: "red" });
  });

  it("shows somebody from the team the last save, then the next, and they send nothing", async () => {
    keep();
    const staff = await observer();
    await advance(2_000);
    expect(staff.canvas.shown).toEqual(["one"]);

    record.rows.set("k1", [stroke("one"), stroke("since")]);
    await advance(30_000);
    expect(staff.canvas.shown).toEqual(["one", "since"]);
    expect(wire.sent).toEqual([]);
    expect(record.saves).toEqual([]);
  });

  it("is left to the people in the room for a student, whose seat is not given it", async () => {
    keep();
    await student();
    await advance(60_000);
    expect(record.reads).toEqual([]);
  });
});

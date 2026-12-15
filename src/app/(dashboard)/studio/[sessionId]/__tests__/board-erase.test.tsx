import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { BOARD_TOPIC, eraseFrame, noticeFrame } from "@/lib/studio/board";

import { FakeRecord, Wire, advance, canvases, person, sit, stroke } from "./fake-class";

/**
 * The board clearing when an operator clears it.
 *
 * This is the half the audit found missing, and it is missing in a way no
 * type-check or lint can see: the admin action deleted the `board.snapshot`
 * rows, the console said "cleared", the audit entry said "cleared", and the
 * strokes stayed on the screen because nothing in this component had ever
 * listened for an erase. A test asserting that the action was called would
 * have passed throughout.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
vi.mock("../pages-actions", () => ({
  addPageAction: vi.fn(async () => undefined),
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

const { Board } = await import("../Board");

const CLEARED = "The board was cleared by the IBGram team.";

let wire: Wire;
let record: FakeRecord;
const tutor = () =>
  sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />);
const student = () =>
  sit(wire, person("student"), (room) => (
    <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />
  ));

/** A tutor with two strokes on the board, and a student looking at them. */
async function lesson() {
  const t = await tutor();
  const s = await student();
  await t.canvas.draw(stroke("line-1", 3), stroke("line-2"));
  await advance(100);
  expect(s.canvas.shown).toEqual(["line-1", "line-2"]);
  return { t, s };
}

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  record = new FakeRecord();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

describe("an operator erasing the board", () => {
  it("clears the live canvas, which is what deleting the rows did not do, and says why", async () => {
    const { t } = await lesson();
    await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED));

    // Tombstoned, not removed: `board.ts` explains why the clear has to be an
    // edit rather than an absence.
    expect(t.canvas.elements).toHaveLength(2);
    expect(t.canvas.shown).toEqual([]);
    expect(t.getByText(CLEARED)).toBeInTheDocument();
  });

  it("leaves the tutor's Undo nothing to bring back", async () => {
    const { t } = await lesson();
    await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED));
    expect(t.canvas.clearHistory).toHaveBeenCalledTimes(1);
  });

  it("does not write the erased board back on the next save", async () => {
    /**
     * The bug, as the auditor described it: the save fires from whatever this
     * component is holding, so an uncleared board re-creates the very rows the
     * operator just deleted.
     */
    await lesson();
    await advance(31_000);
    expect(record.saved("page-1")).toEqual(["line-1", "line-2"]);

    record.refuse = [409];
    await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED));
    await advance(31_000);
    await advance(31_000);
    expect(record.saves.at(-1)).toMatchObject({ page: "page-1", still: null, elements: [] });
  });

  it("is passed on by the tutor's board, to a peer the server missed", async () => {
    /**
     * The server's frame only reaches browsers that are connected with the
     * board open. A phone mid-reconnect gets it from the other peer instead,
     * through the ordinary diff path — which only works because the clear is
     * an element update at a higher version rather than an empty array.
     */
    const { s } = await lesson();
    wire.drop("student-1");
    await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED));
    await advance(1_000);
    expect(s.canvas.shown).toEqual(["line-1", "line-2"]);

    await wire.back("student-1", RoomEvent.Connected);
    await advance(100);
    expect(s.canvas.shown).toEqual([]);
  });

  it("clears the pages that are not open too", async () => {
    const { t } = await lesson();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await t.canvas.draw(stroke("on-2"));
    await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED));
    expect(t.canvas.shown).toEqual([]);
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(0);
    expect(t.canvas.shown).toEqual([]);
  });

  it("is ignored from anybody in the room, and from somebody who left as they sent it", async () => {
    /**
     * Every participant can publish data, so without this the student with the
     * worst afternoon of their life can wipe their tutor's working. A server
     * frame has no sender; a browser's always has an identity, even when its
     * owner has gone by the time it lands and has no participant record left.
     */
    const { t } = await lesson();
    for (const who of ["student-1", "tutor-1", "gone-already"]) {
      await wire.deliver("tutor-1", BOARD_TOPIC, eraseFrame(CLEARED), who);
    }
    expect(t.canvas.shown).toEqual(["line-1", "line-2"]);
    expect(t.queryByText(CLEARED)).toBeNull();
  });

  it("shows a mute notice without touching the strokes, until it is dismissed", async () => {
    const { t } = await lesson();
    const muted = "Your microphone was turned off by the IBGram team.";
    await wire.deliver("tutor-1", BOARD_TOPIC, noticeFrame(muted));
    await advance(60_000);
    expect(t.getByText(muted)).toBeInTheDocument();
    expect(t.canvas.shown).toEqual(["line-1", "line-2"]);
    fireEvent.click(t.getByRole("button", { name: "Dismiss" }));
    expect(t.queryByText(muted)).toBeNull();
  });

  it("clears an observer's board too, without making them publish", async () => {
    /**
     * A read-only observer's token forbids publishing data, so a clear that
     * only travelled by gossip would leave their screen showing a board that
     * no longer exists — and it is a board they are watching for a
     * safeguarding reason.
     */
    const { t } = await lesson();
    const staff = await sit(
      wire,
      person("staff"),
      (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} />,
      { hidden: true },
    );
    await t.canvas.draw(stroke("line-3"));
    await advance(100);
    expect(staff.canvas.shown).toEqual(["line-3"]);
    await wire.deliver("staff-1", BOARD_TOPIC, eraseFrame(CLEARED));

    expect(staff.canvas.shown).toEqual([]);
    expect(wire.sent.filter(({ from }) => from === "staff-1")).toEqual([]);
  });
});

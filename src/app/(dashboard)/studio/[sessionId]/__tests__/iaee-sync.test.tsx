import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import { MAX_MESSAGE_BYTES } from "@/lib/studio/board";
import { MAX_PARAGRAPH_LENGTH } from "@/lib/studio/iaee";

import { type FakeRoom, type Person, Wire, advance, person } from "./fake-class";

/**
 * The IA / EE draft between two screens, over a whole lesson.
 *
 * Every changed paragraph went in one frame, and a frame past the packet limit
 * was dropped whole. The paragraph that pushed it over was in every frame
 * after, so one long paragraph in a script of three bytes a character stopped
 * every edit, by anybody, for the rest of the lesson, with nothing said.
 */

const actions = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../iaee-actions", () => ({
  loadIaEeAction: actions.load,
  saveIaEeAction: actions.save,
  listIaEeRevisionsAction: vi.fn(async () => []),
  restoreIaEeRevisionAction: vi.fn(async () => ({ ok: false, error: "" })),
}));

const { IaEeDocument } = await import("../IaEeDocument");

const TOPIC = "iaee";
const paragraph = (id: string) => ({ id, version: 1, versionNonce: 1, text: "", criterion: null });

let wire: Wire;

/** Somebody at the draft, once the saved copy has arrived. */
async function seat(who: Person) {
  return open(wire.join(who));
}

/** The draft opened on a screen already in the room. */
async function open(room: FakeRoom) {
  const view = render(<IaEeDocument room={room as never} roomId="room-1" canEdit />);
  await advance(0);
  const boxes = () => within(view.container).getAllByLabelText<HTMLTextAreaElement>("Paragraph");
  return {
    room,
    /** The paragraphs, as their text. */
    texts: () => boxes().map((box) => box.value),
    type: (index: number, text: string) => act(async () => void fireEvent.change(boxes()[index]!, { target: { value: text } })),
    boxes,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  actions.load.mockResolvedValue({ setId: "ee", title: "", paragraphs: [paragraph("p1"), paragraph("p2")], checklist: {} });
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("what goes on the wire", () => {
  it("sends a paragraph too long for one packet as a stream, and every edit after it still arrives", async () => {
    const tutor = await seat(person("tutor"));
    const student = await seat(person("student"));

    // Three bytes a character: well inside the paragraph limit, past the packet one.
    const long = "क".repeat(6_000);
    expect(new TextEncoder().encode(long).byteLength).toBeGreaterThan(MAX_MESSAGE_BYTES);
    await tutor.type(0, long);
    await tutor.type(1, "The research question");
    await advance(0);

    expect(student.texts()).toEqual([long, "The research question"]);
    // A frame each, so the long one could not hold the short one back. (The
    // frames addressed to the student are the catch-up when they arrived, and
    // the others without paragraphs are the tutor's own asks.)
    const edits = wire.from("tutor-1", TOPIC).filter(({ to, body }) => !to && body.paragraphs);
    expect(edits.map(({ stream, body }) => [stream, body.paragraphs.map(({ id }: { id: string }) => id)])).toEqual([
      [true, ["p1"]],
      [false, ["p2"]],
    ]);
  });

  it("keeps a paragraph to the length the other screen keeps", async () => {
    const tutor = await seat(person("tutor"));
    expect(tutor.boxes()[0]).toHaveAttribute("maxlength", String(MAX_PARAGRAPH_LENGTH));
  });

  it("takes a paragraph only from the two people writing it, by packet or by stream", async () => {
    const student = await seat(person("student"));
    const parent = wire.join(person("parent"));
    const forged = { paragraphs: [{ ...paragraph("p1"), version: 9, text: "written by the parent" }] };

    await wire.deliver("student-1", TOPIC, forged, "parent-1");
    await act(async () => {
      await parent.localParticipant.sendText(JSON.stringify(forged), { topic: TOPIC });
    });
    await advance(0);

    expect(student.texts()).toEqual(["", ""]);
  });
});

describe("catching up", () => {
  it("tells somebody who arrives the draft, a paragraph a frame, even before their saved copy has opened", async () => {
    const tutor = await seat(person("tutor"));
    // Typed after the save the newcomer will open.
    await tutor.type(0, "Typed since the last save");

    const student = await seat(person("student"));

    expect(student.texts()).toEqual(["Typed since the last save", ""]);
    const told = wire.sent.filter((frame) => frame.topic === TOPIC && frame.to?.includes("student-1"));
    // Told on arrival and again when the panel asked: a paragraph a frame, each of them.
    expect(new Set(told.map(({ body }) => body.paragraphs.map(({ id }: { id: string }) => id).join()))).toEqual(
      new Set(["p1", "p2"]),
    );
    // Nothing without a version: an older title or checklist would replace a newer one.
    expect(told.every(({ body }) => Object.keys(body).join() === "paragraphs")).toBe(true);
  });

  it("is asked for by a screen that opens the draft after the catch-up went by, and again when its line is back", async () => {
    const tutor = await seat(person("tutor"));
    await tutor.type(0, "Typed since the last save");

    // The classroom opens the panel on the tutor's stage frame, which comes in
    // the same burst as the paragraphs told on arrival: those go by first.
    const room = wire.join(person("student"));
    await advance(0);
    const student = await open(room);
    expect(student.texts()).toEqual(["Typed since the last save", ""]);

    // However often it asks, one answer every two seconds.
    const answers = () => wire.sent.filter((frame) => frame.from === "tutor-1" && frame.to?.includes("student-1")).length;
    const before = answers();
    await wire.deliver("tutor-1", TOPIC, { ask: true }, "student-1");
    expect(answers()).toBe(before);
    await advance(2_000);

    wire.drop("student-1");
    await tutor.type(1, "Typed while the student's line was down");
    await advance(0);
    expect(student.texts()[1]).toBe("");

    await wire.back("student-1", RoomEvent.Reconnected);
    await advance(0);
    expect(student.texts()).toEqual(["Typed since the last save", "Typed while the student's line was down"]);
  });

  it("tells the room what was typed while this screen's line was down, once it is back", async () => {
    const tutor = await seat(person("tutor"));
    const student = await seat(person("student"));

    wire.drop("tutor-1");
    await tutor.type(0, "Typed with the line down");
    await advance(0);
    expect(student.texts()).toEqual(["", ""]);

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await advance(0);
    expect(student.texts()).toEqual(["Typed with the line down", ""]);
  });
});

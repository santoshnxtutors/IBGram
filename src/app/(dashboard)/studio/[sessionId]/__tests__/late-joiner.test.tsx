import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { RoomEvent } from "livekit-client";

import type { Markscheme, PaperQuestion } from "@/lib/studio/pastpaper";

import { type FakeRoom, Wire, person } from "./fake-class";

/**
 * What a class is told once, for somebody who was not there to be told.
 *
 * A question, a spotlight and a poll travel as one frame each, and that frame
 * is the only copy. A student who joined late, reloaded, or whose line dropped
 * for the second it was sent sat looking at an empty screen while the tutor
 * taught from a full one. (The graph has the same tests beside its own.)
 */

const server = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
  scheme: vi.fn(),
  release: vi.fn(),
  signal: vi.fn(async () => {}),
  kept: vi.fn(async () => []),
  vote: vi.fn(async () => {}),
}));
vi.mock("../paper-actions", () => ({
  listPaperQuestionsAction: server.list,
  openPaperAction: server.open,
  loadMarkschemeAction: server.scheme,
  releaseMarkschemeAction: server.release,
}));
vi.mock("../actions", () => ({ recordChannelAction: server.signal, classroomSignalsAction: server.kept }));
vi.mock("../poll-actions", () => ({
  openPollAction: vi.fn(async () => {}),
  closePollAction: vi.fn(async () => {}),
  revealPollAction: vi.fn(async () => {}),
  votePollAction: server.vote,
  muteParticipantAction: vi.fn(async () => {}),
  spotlightAction: vi.fn(async () => {}),
}));

const { PastPaper } = await import("../PastPaper");
const { HandQueue, useSpotlight } = await import("../HandQueue");
const { Polls } = await import("../Polls");

let wire: Wire;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });

/** Put somebody in the class, in front of one of its panels. */
async function seat(who: ReturnType<typeof person>, ui: (room: FakeRoom, role: string) => React.ReactElement) {
  const room = wire.join(who);
  const view = render(ui(room, who.attributes.role!));
  await settle();
  return { room, unmount: view.unmount, ...within(view.container) };
}

const press = async (button: HTMLElement) => {
  fireEvent.click(button);
  await settle();
};

beforeEach(() => {
  wire = new Wire();
  sessionStorage.clear();
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("a past-paper question", () => {
  const question = (id: string, topic: string): PaperQuestion => ({
    id,
    subject: "physics",
    level: "HL",
    session: "IBGram Practice Set 1",
    paper: "Paper 2",
    questionNumber: "1",
    marks: 4,
    topic,
    text: `Show that ${topic} is conserved.`,
    tutorHint: "They forget the recoil.",
  });
  const momentum = question("phy-hl-01", "momentum");
  const scheme: Markscheme = { questionId: "phy-hl-01", totalMarks: 4, points: [{ marks: 4, text: "before = after" }] };

  const paper = (shown = true) =>
    function Paper(room: FakeRoom, role: string) {
      return <PastPaper room={room as never} roomId="room-1" role={role} canModerate={role === "tutor"} shown={shown} />;
    };

  beforeEach(() => {
    server.list.mockResolvedValue([momentum, question("phy-hl-02", "energy")]);
    server.open.mockImplementation(async ({ questionId }: { questionId: string }) =>
      questionId === "phy-hl-01" ? momentum : question(questionId, "energy"),
    );
    server.release.mockResolvedValue(scheme);
  });

  /** A tutor with the first question up in front of the class. */
  async function teaching() {
    const tutor = await seat(person("tutor"), paper());
    await press(tutor.getByRole("button", { name: /^momentum/ }));
    return tutor;
  }

  const release = async (tutor: Awaited<ReturnType<typeof teaching>>) => {
    await press(tutor.getByRole("button", { name: "Release to student" }));
    await press(tutor.getByRole("button", { name: "Yes, release it" }));
  };

  it("is put in front of a student who arrives after it, before they have opened the tab", async () => {
    await teaching();
    const student = await seat(person("student"), paper(false));

    expect(student.getByText(momentum.text)).toBeInTheDocument();
    // The question, and nothing the tutor holds about it.
    const told = wire.sent.filter((frame) => frame.to?.includes("student-1"));
    expect(told.map((frame) => frame.body.t)).toEqual(["open"]);
    expect(JSON.stringify(told)).not.toContain("recoil");
  });

  it("comes with the markscheme once that is released, and not before", async () => {
    const tutor = await teaching();
    await release(tutor);
    const student = await seat(person("student"), paper(false));

    expect(student.getByText("before = after")).toBeInTheDocument();
  });

  it("is still the tutor's after a reload, and the class keeps what was released", async () => {
    const tutor = await teaching();
    const student = await seat(person("student"), paper());
    await release(tutor);
    expect(student.getByText("before = after")).toBeInTheDocument();

    // The page goes, and the same tab opens on the class again.
    tutor.unmount();
    await wire.leave("tutor-1");
    server.open.mockClear();
    const back = await seat(person("tutor"), paper(false));
    await wire.back("tutor-1", RoomEvent.Connected);
    await settle();

    expect(back.getByText(momentum.text)).toBeInTheDocument();
    expect(student.getByText("before = after")).toBeInTheDocument();
    // Opening it is what writes "this was taught" into the record, and it was taught once.
    expect(server.open).not.toHaveBeenCalled();
    expect((await seat(person("student", "late"), paper(false))).getByText(momentum.text)).toBeInTheDocument();
  });

  it("is not taken off the class by a tutor who has not got it back yet", async () => {
    const tutor = await teaching();
    const student = await seat(person("student"), paper());
    tutor.unmount();
    await wire.leave("tutor-1");

    let answer: (list: PaperQuestion[]) => void = () => {};
    server.list.mockReturnValue(new Promise<PaperQuestion[]>((resolve) => (answer = resolve)));
    const back = await seat(person("tutor"), paper(false));
    await wire.back("tutor-1", RoomEvent.Connected);
    await settle();
    expect(student.getByText(momentum.text)).toBeInTheDocument();

    // Somebody else came in meanwhile, and the tutor had nothing to tell them with.
    const late = await seat(person("student", "late"), paper(false));
    expect(late.queryByText(momentum.text)).toBeNull();
    await act(async () => answer([momentum]));
    await settle();
    expect(back.getByText(momentum.text)).toBeInTheDocument();
    expect(late.getByText(momentum.text)).toBeInTheDocument();
  });

  it("goes when it was taken down with the line down", async () => {
    const tutor = await teaching();
    const student = await seat(person("student"), paper());
    wire.drop("tutor-1");
    await press(tutor.getByRole("button", { name: "Take the question down" }));
    expect(student.getByText(momentum.text)).toBeInTheDocument();

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await settle();
    expect(student.queryByText(momentum.text)).toBeNull();
    expect(wire.refused).toBe(0);
  });

  it("is not taken off the class by the tutor opening it in a second tab", async () => {
    const tutor = await teaching();
    const student = await seat(person("student"), paper());
    // The second tab takes the seat, and remembers nothing, so it knows of no question.
    tutor.unmount();
    await wire.leave("tutor-1");
    sessionStorage.clear();
    await seat(person("tutor"), paper(false));
    await wire.back("tutor-1", RoomEvent.Connected);
    await settle();
    expect(student.getByText(momentum.text)).toBeInTheDocument();
  });

  it("lets a tutor whose question could not be got back go on teaching", async () => {
    const tutor = await teaching();
    tutor.unmount();
    await wire.leave("tutor-1");
    server.list.mockRejectedValue(new Error("offline"));
    const back = await seat(person("tutor"), paper(false));
    await settle();
    expect(back.queryByText(momentum.text)).toBeNull();
  });

  it("is not brought back by a reload after it was taken down", async () => {
    const tutor = await teaching();
    await press(tutor.getByRole("button", { name: "Take the question down" }));
    tutor.unmount();
    await wire.leave("tutor-1");

    const back = await seat(person("tutor"), paper(false));
    expect(back.queryByText(momentum.text)).toBeNull();
  });

  it("asks for the practice sets only once the tutor opens the tab", async () => {
    await seat(person("tutor"), paper(false));
    expect(server.list).not.toHaveBeenCalled();
    await seat(person("student"), paper());
    expect(server.list).not.toHaveBeenCalled();
  });
});

describe("the spotlight", () => {
  function Tile({ room, role }: { room: FakeRoom; role: string }) {
    const { spotlight, setSpotlight } = useSpotlight({
      room: room as never,
      roomId: "room-1",
      role,
      canModerate: role === "tutor",
    });
    return (
      <button type="button" onClick={() => setSpotlight(spotlight ? null : "asha")}>
        {spotlight ?? "nobody"}
      </button>
    );
  }
  const tile = (room: FakeRoom, role: string) => <Tile room={room} role={role} />;

  it("is on whoever the tutor put it on, for a student who arrives after", async () => {
    const tutor = await seat(person("tutor"), tile);
    await press(tutor.getByRole("button"));

    expect((await seat(person("student"), tile)).getByRole("button")).toHaveTextContent("asha");
  });

  it("comes off everybody when the tutor who put it on has reloaded", async () => {
    const tutor = await seat(person("tutor"), tile);
    const student = await seat(person("student"), tile);
    await press(tutor.getByRole("button"));
    expect(student.getByRole("button")).toHaveTextContent("asha");

    tutor.unmount();
    await wire.leave("tutor-1");
    await seat(person("tutor"), tile);
    await wire.back("tutor-1", RoomEvent.Connected);
    await settle();
    expect(student.getByRole("button")).toHaveTextContent("nobody");
  });
});

describe("a poll", () => {
  const polls = (room: FakeRoom, role: string) => (
    <Polls room={room as never} roomId="room-1" role={role} canModerate={role === "tutor"} />
  );

  async function asking() {
    const tutor = await seat(person("tutor"), polls);
    await press(tutor.getByRole("button", { name: /^True \/ False/ }));
    fireEvent.change(tutor.getByLabelText("Poll question"), { target: { value: "Is it continuous?" } });
    await press(tutor.getByRole("button", { name: "Ask it" }));
    return tutor;
  }

  it("is asked of a student who arrives while it is open, with no answer in it", async () => {
    await asking();
    const student = await seat(person("student"), polls);

    expect(student.getByText("Is it continuous?")).toBeInTheDocument();
    expect(wire.from("tutor-1", "poll").at(-1)!.body).not.toHaveProperty("answer");
  });

  it("counts an answer given while the student's line was down, once", async () => {
    const tutor = await asking();
    const student = await seat(person("student"), polls);
    wire.drop("student-1");
    await press(student.getByRole("button", { name: "True" }));
    expect(tutor.getByRole("status")).toHaveTextContent("0 answers in");

    await wire.back("student-1", RoomEvent.Reconnected);
    await settle();
    expect(tutor.getByRole("status")).toHaveTextContent("1 answer in");
    // To the tutor alone: a vote the room could hear is a vote anybody could tally.
    expect(wire.from("student-1", "poll").map((frame) => frame.to)).toEqual([["tutor-1"]]);
  });

  it("does not ask somebody again who has answered", async () => {
    await asking();
    const student = await seat(person("student"), polls);
    await press(student.getByRole("button", { name: "True" }));

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await settle();
    expect(student.getByRole("button", { name: "✓ True" })).toBeInTheDocument();
  });

  it.each([
    ["closed", "Stop taking answers", "Answers are closed."],
    ["shown to the class", /^Show the class/, "0 answers in the class."],
  ])("is %s for a student whose tutor's line was down at the time", async (_what, button, says) => {
    const tutor = await asking();
    const student = await seat(person("student"), polls);
    wire.drop("tutor-1");
    await press(tutor.getByRole("button", { name: button }));

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await settle();
    expect(student.getByRole("status")).toHaveTextContent(says);
    expect(student.getByRole("button", { name: /^True/ })).toBeDisabled();
  });
});

describe("the hand queue's key", () => {
  const queue = (keysOn: boolean) =>
    function Queue(room: FakeRoom, role: string) {
      return (
        <HandQueue
          room={room as never}
          roomId="room-1"
          role={role}
          canModerate
          participants={[]}
          spotlight={null}
          onSpotlight={() => {}}
          keysOn={keysOn}
        />
      );
    };

  it.each([
    [true, 0],
    [false, 1],
  ])("takes the first hand down only while the queue is on screen (%s)", async (keysOn, left) => {
    const tutor = await seat(person("tutor"), queue(keysOn));
    wire.join(person("student"));
    await wire.deliver("tutor-1", "studio", { kind: "hand.raise", id: "h1", at: 1 }, "student-1");
    expect(tutor.getAllByRole("button", { name: /hand down/ })).toHaveLength(1);

    fireEvent.keyDown(window, { key: "l" });
    await settle();
    expect(tutor.queryAllByRole("button", { name: /hand down/ })).toHaveLength(left);
  });
});

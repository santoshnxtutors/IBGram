import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type Room, RoomEvent } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MessageBubble } from "@/components/threads/MessageBubble";
import type { ThreadMessage, ThreadParticipantView } from "@/components/threads/types";
import { CHANNEL_TOPIC } from "@/lib/studio/channel";
import { SEND_REFUSAL_MESSAGES } from "@/lib/threads/types";

/**
 * The classroom's chat panel, drawn by the shared thread stack.
 *
 * The plan's sentence is "not a second chat stack", and the failure it guards
 * against is quiet: a panel can look like a chat and still be a text box over
 * the data channel. So these tests check the two seams a screenshot cannot:
 *
 *   1. **What the panel draws comes from the thread route**, through the same
 *      `ThreadView` and `Composer` every conversation uses — which is where the
 *      attachments, replies and unsend come from.
 *   2. **The wire carries no words.** A send goes to the server; the room only
 *      hears a ping. A packet that brings text along is drawn as nothing, or
 *      one student could put a line on every screen in a voice the record
 *      never kept.
 */

const spies = vi.hoisted(() => ({ record: vi.fn(), kept: vi.fn(async (): Promise<unknown[]> => []) }));

vi.mock("next/navigation", () => ({ useParams: () => ({ sessionId: "sess-1" }) }));
vi.mock("../actions", () => ({ recordChannelAction: spies.record, classroomSignalsAction: spies.kept }));

import type { PutOnBoard } from "../board-picture";
import { type PanelState, SidePanel } from "../SidePanel";

import { Wire, person as seated } from "./fake-class";

const ENDPOINT = "/studio/sess-1/chat/";

function person(userId: string, role: string, name: string, extra: Partial<ThreadParticipantView> = {}) {
  return { userId, role, invisible: false, leftAt: null, name, avatarUrl: null, ...extra } as ThreadParticipantView;
}

function line(id: string, senderId: string, body: string, viewer: string): ThreadMessage {
  return {
    id,
    senderId,
    body,
    kind: "text",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    createdAt: "2026-11-30T10:05:00.000Z",
    readAt: null,
    deletedAt: null,
    replyTo: null,
    mine: senderId === viewer,
  };
}

let served: { participants: ThreadParticipantView[]; messages: ThreadMessage[] };

const answer = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  // A photo in the chat, as the class's private store hands it over.
  if (url.startsWith("/api/media/")) return { ok: true, blob: async () => new Blob(["photo"], { type: "image/jpeg" }) } as Response;
  if (init?.method === "POST") {
    return answer({ ok: true, message: line("m-new", "u-tutor", "hello", "u-tutor") });
  }
  return answer({
    ok: true,
    marked: 0,
    thread: {
      id: "thread-1",
      kind: "classroom",
      subject: "Maths AA HL class",
      status: "active",
      permanent: false,
      createdAt: "2026-11-30T10:00:00.000Z",
      ...served,
    },
  });
});

/** A room with its socket taken out, the student in it, and a record of what this person published. */
function fakeRoom(identity: string) {
  const wire = new Wire();
  const room = wire.join(seated("tutor", identity)) as unknown as Room;
  wire.join(seated("student", "u-student"));
  return {
    wire,
    room,
    deliver: (from: string, packet: unknown) => wire.deliver(identity, CHANNEL_TOPIC, packet, from),
    published: () => wire.from(identity, CHANNEL_TOPIC).map((frame) => frame.body as Record<string, unknown>),
  };
}

const nameOf = (identity: string) => identity;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  spies.record.mockClear();
  spies.kept.mockReset();
  spies.kept.mockResolvedValue([]);
  spies.record.mockReset();
  sessionStorage.clear();
  served = {
    participants: [
      person("u-tutor", "tutor", "Vikram Mehta", { isSelf: true }),
      person("u-student", "student", "Asha Rao"),
    ],
    messages: [line("m1", "u-student", "See you at question 4", "u-tutor")],
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the class chat panel", () => {
  it("draws the thread from the route, through the shared composer, with the record notice first", async () => {
    const { room } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="chat" />);

    expect(await screen.findByText("See you at question 4")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(ENDPOINT, { cache: "no-store" });
    // The shared Composer, not a bespoke input: its attach button is the tell.
    expect(screen.getByTitle("Attach files")).toBeTruthy();
    expect(screen.getByPlaceholderText("Write a message…")).toBeTruthy();
    // Said before anybody types, and true: unsend does not reach the record.
    expect(screen.getByText(/kept with the lesson record/)).toBeTruthy();
  });

  it("sends through the thread route and rings the room with a ping that carries no words", async () => {
    const { room, published } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="chat" />);
    const box = await screen.findByPlaceholderText("Write a message…");

    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(published()).toHaveLength(1));
    const posted = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(posted?.[0]).toBe(ENDPOINT);
    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ body: "hello", replyToId: null });

    const [ping] = published();
    expect(ping).toMatchObject({ kind: "chat" });
    expect(ping).not.toHaveProperty("text");
    // The route wrote the evidence in the message's own transaction; a second
    // write from here would be a second copy of every line in the record.
    expect(spies.record).not.toHaveBeenCalled();
  });

  it("re-reads the thread when somebody else's ping arrives, and draws none of the packet's own text", async () => {
    const { room, deliver } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="chat" />);
    await screen.findByText("See you at question 4");

    served.messages = [...served.messages, line("m2", "u-student", "done, what next?", "u-tutor")];
    await deliver("u-student", { kind: "chat", id: "p1", text: "words the server never stored" });

    expect(await screen.findByText("done, what next?")).toBeTruthy();
    expect(screen.queryByText("words the server never stored")).toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => !init?.method)).toHaveLength(2);
  });

  it("gives an invisible observer no composer, says why in the contract's words, and stays silent", async () => {
    /**
     * An observer is invisible to the room and must stay so: no line, no
     * ping. The reason is the thread contract's own sentence, so the panel
     * cannot drift from the rule the server enforces.
     */
    served.participants = [
      person("u-tutor", "tutor", "Vikram Mehta"),
      person("u-student", "student", "Asha Rao"),
      person("u-ops", "observer", "Ops Desk", { invisible: true, isSelf: true }),
    ];
    const { room, published } = fakeRoom("u-ops");
    render(<SidePanel room={room} roomId="room-1" role="staff" canPublish={false} nameOf={nameOf} tab="chat" />);

    expect(await screen.findByText(SEND_REFUSAL_MESSAGES["observer-cannot-send"])).toBeTruthy();
    expect(screen.queryByPlaceholderText("Write a message…")).toBeNull();
    expect(published()).toEqual([]);
  });
});

describe("hands and doubts after a reload", () => {
  it("brings back the doubts and the raised hand the record kept", async () => {
    /**
     * They lived only in this browser's state, so a reload emptied the Doubts
     * tab and dropped the student's hand while every row was in StudioEvent.
     */
    spies.kept.mockResolvedValue([
      { id: "ev-1", kind: "doubt.pin", actorUserId: "u-student", at: 100, text: "Why does the dx stay?", role: "student" },
      { id: "ev-2", kind: "hand.raise", actorUserId: "u-student", at: 200, role: "student" },
    ]);
    const { room } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="doubts" />);

    expect(await screen.findByText("Why does the dx stay?")).toBeTruthy();
    expect(screen.getByText(/u-student has a question/)).toBeTruthy();
    expect(spies.kept).toHaveBeenCalledWith({ roomId: "room-1" });
  });

  it("lets the tutor pin a doubt for the student, and keeps it under the id it travelled with", async () => {
    const { room, published } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="doubts" />);
    const box = screen.getByLabelText("Pin a doubt");

    fireEvent.change(box, { target: { value: "She asked about the limits" } });
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));

    await waitFor(() => expect(spies.record).toHaveBeenCalled());
    const [sent] = published();
    expect(sent).toMatchObject({ kind: "doubt.pin", text: "She asked about the limits" });
    expect(spies.record).toHaveBeenCalledWith({
      roomId: "room-1",
      kind: "doubt.pin",
      text: "She asked about the limits",
      id: sent!.id,
    });
  });

  it("goes back in the box with the reason when the server never got it, and is pinned again as the same one", async () => {
    vi.useFakeTimers();
    try {
      spies.record.mockRejectedValue(new Error("offline"));
      const { room, published } = fakeRoom("u-student");
      render(<SidePanel room={room} roomId="room-1" role="student" canPublish nameOf={nameOf} tab="doubts" />);
      const box = screen.getByLabelText("Pin a doubt");
      const pin = async () => {
        fireEvent.click(screen.getByRole("button", { name: "Pin" }));
        await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      };

      fireEvent.change(box, { target: { value: "Why does the dx stay?" } });
      await pin();
      expect(spies.record).toHaveBeenCalledTimes(3);
      expect(screen.getByRole("alert")).toHaveTextContent("not homework yet");
      expect(box).toHaveValue("Why does the dx stay?");

      spies.record.mockResolvedValue(undefined);
      await pin();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(box).toHaveValue("");
      // The room was shown it the first time. Under a new id it would be there twice.
      const [first, second] = published();
      expect(second!.id).toBe(first!.id);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a hand or a doubt sent into a dropped line", () => {
  /** The tutor and the student, each looking at the doubts on their own screen. */
  async function both() {
    const wire = new Wire();
    const handRef = { current: null as (() => void) | null };
    const state = { tutor: null as PanelState | null };
    const seat = async (role: "tutor" | "student", id = `u-${role}`) => {
      const room = wire.join(seated(role, id)) as unknown as Room;
      const view = render(
        <SidePanel
          room={room}
          roomId="room-1"
          role={role}
          canPublish
          nameOf={nameOf}
          tab={role === "tutor" ? "chat" : "doubts"}
          handRef={role === "student" ? handRef : undefined}
          onState={role === "tutor" ? (next) => (state.tutor = next) : undefined}
        />,
      );
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
      return view;
    };
    const tutor = await seat("tutor");
    await seat("student");
    const raise = () => act(async () => handRef.current!());
    const pin = async (text: string) => {
      fireEvent.change(screen.getAllByLabelText("Pin a doubt").at(-1)!, { target: { value: text } });
      await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Pin" }).at(-1)!));
    };
    return { wire, state, tutor, seat, raise, pin };
  }

  it("reaches the tutor when the student's line is back, once", async () => {
    const { wire, state, raise, pin } = await both();
    wire.drop("u-student");
    await raise();
    await pin("Why does the dx stay?");
    expect(state.tutor).toMatchObject({ hands: 0, doubts: 0 });

    await wire.back("u-student", RoomEvent.Reconnected);
    expect(state.tutor).toMatchObject({ hands: 1, doubts: 1 });
    await wire.back("u-student", RoomEvent.Reconnected);
    expect(state.tutor).toMatchObject({ hands: 1, doubts: 1 });
    expect(wire.refused).toBe(0);
  });

  it("reaches a tutor who was the one away", async () => {
    const { wire, state, tutor, seat, raise, pin } = await both();
    tutor.unmount();
    await wire.leave("u-tutor");
    await raise();
    await pin("Why does the dx stay?");

    // Two people share this test's storage, and no two people share a tab's.
    sessionStorage.clear();
    await seat("tutor");
    expect(state.tutor).toMatchObject({ hands: 1, doubts: 1 });
  });

  it("is taken down again for everybody when it was lowered with the line down", async () => {
    const { wire, state, raise } = await both();
    await raise();
    expect(state.tutor).toMatchObject({ hands: 1 });
    wire.drop("u-student");
    await raise();

    await wire.back("u-student", RoomEvent.Connected);
    expect(state.tutor).toMatchObject({ hands: 0 });
  });

  it("is not taken down by the student's reload, before the new page knows the hand is up", async () => {
    const { wire, state, seat, raise } = await both();
    await raise();
    expect(state.tutor).toMatchObject({ hands: 1 });

    await seat("student");
    await wire.back("u-student", RoomEvent.Connected);
    expect(state.tutor).toMatchObject({ hands: 1 });
  });

  it("brings the chat up to date with what was sent meanwhile", async () => {
    const { wire } = await both();
    const reads = () => fetchMock.mock.calls.filter(([, init]) => !init?.method).length;
    const before = reads();
    await wire.back("u-tutor", RoomEvent.Connected);
    expect(reads()).toBe(before + 1);
  });
});

describe("what the room shows of the panel while it is out of sight", () => {
  it("counts the lines and doubts of others that have not been looked at, and a reload does not start again", async () => {
    let state: PanelState | null = null;
    const { room, deliver } = fakeRoom("u-tutor");
    const panel = (tab: "chat" | "doubts", shown: boolean) => (
      <SidePanel
        room={room}
        roomId="room-1"
        role="tutor"
        canPublish
        nameOf={nameOf}
        tab={tab}
        shown={shown}
        onState={(next) => (state = next)}
      />
    );
    const first = render(panel("chat", false));
    await waitFor(() => expect(state).toMatchObject({ unread: 1, doubts: 0 }));
    await deliver("u-student", { kind: "doubt.pin", id: "d1", text: "Why?" });
    expect(state).toMatchObject({ doubts: 1 });

    first.rerender(panel("doubts", true));
    await waitFor(() => expect(state).toMatchObject({ doubts: 0 }));

    first.unmount();
    spies.kept.mockResolvedValue([{ id: "ev-1", kind: "doubt.pin", actorUserId: "u-student", at: 100, text: "Why?" }]);
    render(panel("chat", false));
    expect(await screen.findByText("Why?")).toBeInTheDocument();
    expect(state).toMatchObject({ doubts: 0 });
  });
});

describe("I'm lost, from the bar along the bottom", () => {
  async function seats() {
    const wire = new Wire();
    const lostRef = { current: null as (() => void) | null };
    const state = { tutor: null as PanelState | null };
    const tutorRoom = wire.join(seated("tutor", "u-tutor")) as unknown as Room;
    render(
      <SidePanel
        room={tutorRoom}
        roomId="room-1"
        role="tutor"
        canPublish
        nameOf={nameOf}
        tab="chat"
        onState={(next) => (state.tutor = next)}
      />,
    );
    const studentRoom = wire.join(seated("student", "u-student")) as unknown as Room;
    render(<SidePanel room={studentRoom} roomId="room-1" role="student" canPublish nameOf={nameOf} tab="doubts" lostRef={lostRef} />);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    return { wire, lostRef, state };
  }

  it("is pinned as the student's doubt, raises the tutor's badge, and leaves what they were typing", async () => {
    const { wire, lostRef, state } = await seats();
    const box = screen.getAllByLabelText("Pin a doubt").at(-1)!;
    fireEvent.change(box, { target: { value: "why does the" } });

    await act(async () => lostRef.current!());

    const [sent] = wire.from("u-student", CHANNEL_TOPIC).map((frame) => frame.body as Record<string, unknown>);
    expect(sent).toMatchObject({ kind: "doubt.pin", text: "I'm lost here" });
    // The same keeping as a typed doubt, so it reaches the class record with the board.
    expect(spies.record).toHaveBeenCalledWith({ roomId: "room-1", kind: "doubt.pin", text: "I'm lost here", id: sent!.id });
    expect(state.tutor).toMatchObject({ doubts: 1 });
    expect(box).toHaveValue("why does the");
  });

  it("is a doubt only from a seat that may pin one, by the role signed into its token", async () => {
    const { wire, state } = await seats();
    wire.join(seated("parent", "u-parent"));

    await wire.deliver("u-tutor", CHANNEL_TOPIC, { kind: "doubt.pin", id: "d-parent", text: "I'm lost here" }, "u-parent");
    expect(state.tutor).toMatchObject({ doubts: 0 });

    await wire.deliver("u-tutor", CHANNEL_TOPIC, { kind: "doubt.pin", id: "d-student", text: "I'm lost here" }, "u-student");
    expect(state.tutor).toMatchObject({ doubts: 1 });
  });

  /** A class of several, each at their own panel, on the chat so a new doubt counts as unseen. */
  function groupClass() {
    const wire = new Wire();
    const seat = (role: string, identity: string, extra: Partial<Parameters<typeof SidePanel>[0]> = {}) =>
      render(
        <SidePanel
          room={wire.join(seated(role, identity)) as unknown as Room}
          roomId="room-1"
          role={role}
          canPublish
          nameOf={nameOf}
          tab="chat"
          {...extra}
        />,
      );
    const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    return { wire, seat, settle };
  }

  it("is told to the tutor alone: a classmate or a parent is not shown who is lost, then or on arriving", async () => {
    const { wire, seat, settle } = groupClass();
    const lostRef = { current: null as (() => void) | null };
    const state = { tutor: null as PanelState | null, ben: null as PanelState | null };
    seat("tutor", "u-tutor", { onState: (next) => (state.tutor = next) });
    const ben = seat("student", "u-ben", { onState: (next) => (state.ben = next) });
    const parent = seat("parent", "u-parent");
    seat("student", "u-asha", { lostRef });
    await settle();

    await act(async () => lostRef.current!());
    await settle();

    expect(state.tutor).toMatchObject({ doubts: 1 });
    expect(state.ben).toMatchObject({ doubts: 0 });
    expect(within(ben.container).queryByText("I'm lost here")).toBeNull();
    expect(within(parent.container).queryByText("I'm lost here")).toBeNull();

    // Told again to whoever arrives, only if they teach.
    seat("student", "u-cleo");
    seat("tutor", "u-tutor-2");
    await settle();
    const pins = wire.from("u-asha", CHANNEL_TOPIC).filter(({ body }) => body.kind === "doubt.pin");
    expect(pins.map(({ to }) => to)).toEqual([["u-tutor"], ["u-tutor-2"]]);
  });

  it("comes back after a reload for the tutor and the student who said it, and for no classmate", async () => {
    spies.kept.mockResolvedValue([
      { id: "ev-1", kind: "doubt.pin", actorUserId: "u-asha", at: 100, text: "I'm lost here", role: "student" },
      { id: "ev-2", kind: "doubt.pin", actorUserId: "u-asha", at: 200, text: "Why does the dx stay?", role: "student" },
    ]);
    const { seat } = groupClass();
    const tutor = seat("tutor", "u-tutor");
    const asha = seat("student", "u-asha");
    const ben = seat("student", "u-ben");

    expect(await within(ben.container).findByText("Why does the dx stay?")).toBeInTheDocument();
    expect(within(ben.container).queryByText("I'm lost here")).toBeNull();
    expect(within(tutor.container).getByText("I'm lost here")).toBeInTheDocument();
    expect(within(asha.container).getByText("I'm lost here")).toBeInTheDocument();
  });
});

describe("a photo from the chat onto the board", () => {
  const photo = (id: string, senderId: string, viewer: string): ThreadMessage => ({
    ...line(id, senderId, "", viewer),
    kind: "image",
    attachmentUrl: `/api/media/chat/thread-1/${id}.jpg`,
    attachmentName: `${id}.jpg`,
    attachmentMime: "image/jpeg",
    attachmentSize: 2_400_000,
  });
  /** The size of every picture drawn for the board. jsdom has no pixels. */
  let drawn: Array<[number, number]>;

  beforeEach(() => {
    drawn = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done, type) {
      drawn.push([this.width, this.height]);
      done(new Blob(["jpeg"], { type }));
    });
    vi.stubGlobal("createImageBitmap", async () => ({ width: 4_000, height: 3_000, close() {} }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is offered on a photo in the tutor's chat, not on a line of text, and hands the board the photo 1600 px across", async () => {
    served.messages = [...served.messages, photo("p1", "u-student", "u-tutor")];
    const put = vi.fn<PutOnBoard>();
    const { room } = fakeRoom("u-tutor");
    render(<SidePanel room={room} roomId="room-1" role="tutor" canPublish nameOf={nameOf} tab="chat" onPutOnBoard={put} />);

    const button = await screen.findByRole("button", { name: "Put on the board" });
    expect(screen.getAllByRole("button", { name: "Put on the board" })).toHaveLength(1);
    fireEvent.click(button);

    expect(put).toHaveBeenCalledTimes(1);
    const [picture, what] = put.mock.calls[0]!;
    expect(what).toBe("Chat photo");
    expect((await picture).type).toBe("image/jpeg");
    expect(fetchMock).toHaveBeenCalledWith("/api/media/chat/thread-1/p1.jpg", { credentials: "same-origin" });
    expect(drawn).toEqual([[1_600, 1_200]]);
  });

  it("is nowhere on a student's panel: the room hands the action to the tutor's alone", async () => {
    served.messages = [...served.messages, photo("p1", "u-tutor", "u-student")];
    const { room } = fakeRoom("u-student");
    render(<SidePanel room={room} roomId="room-1" role="student" canPublish nameOf={nameOf} tab="chat" />);

    expect(await screen.findByAltText("p1.jpg")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put on the board" })).toBeNull();
  });

  it("is not on a photo still on its way: the board fetches the server's copy", () => {
    const bubble = (sent: Partial<ThreadMessage>) => (
      <MessageBubble
        message={{ ...photo("p2", "u-tutor", "u-tutor"), ...sent }}
        grouped={false}
        onOpenImage={() => {}}
        onJumpTo={() => {}}
        onPutOnBoard={() => {}}
      />
    );
    const view = render(bubble({ pending: true, attachmentUrl: "blob:p2" }));
    expect(screen.queryByRole("button", { name: "Put on the board" })).toBeNull();
    view.rerender(bubble({ failed: true }));
    expect(screen.queryByRole("button", { name: "Put on the board" })).toBeNull();
    view.rerender(bubble({}));
    expect(screen.getByRole("button", { name: "Put on the board" })).toBeInTheDocument();
  });

  it("is drawn in the room's surface and ink, not the bubble's inset: in the dark room that inset is pale under white", () => {
    render(
      <MessageBubble
        message={photo("p3", "u-tutor", "u-tutor")}
        grouped={false}
        onOpenImage={() => {}}
        onJumpTo={() => {}}
        onPutOnBoard={() => {}}
      />,
    );
    const button = screen.getByRole("button", { name: "Put on the board" });
    expect(button.className).toContain("bg-[var(--ac-surface)]");
    expect(button.className).toContain("text-[var(--ac-ink)]");
    expect(button.className).not.toContain("--ac-navy-700");
  });
});

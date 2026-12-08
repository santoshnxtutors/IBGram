import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Room, RoomEvent } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { SidePanel } from "../SidePanel";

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

const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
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

/** A room with its socket taken out: listeners, and a record of what was published. */
function fakeRoom(identity: string) {
  const listeners = new Set<(...args: unknown[]) => void>();
  const publishData = vi.fn<(payload: Uint8Array, options?: unknown) => Promise<void>>(async () => {});
  const room = {
    localParticipant: { identity, publishData },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      if (event === RoomEvent.DataReceived) listeners.add(listener);
      return room;
    },
    off: (_event: string, listener: (...args: unknown[]) => void) => {
      listeners.delete(listener);
      return room;
    },
  };
  const deliver = (from: string, packet: unknown) => {
    for (const listener of listeners) {
      listener(new TextEncoder().encode(JSON.stringify(packet)), { identity: from }, undefined, CHANNEL_TOPIC);
    }
  };
  const published = () =>
    publishData.mock.calls.map(([payload]) => JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>);
  return { room: room as unknown as Room, publishData, deliver, published };
}

const nameOf = (identity: string) => identity;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  spies.record.mockClear();
  spies.kept.mockReset();
  spies.kept.mockResolvedValue([]);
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
    deliver("u-student", { kind: "chat", id: "p1", text: "words the server never stored" });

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
    const { room, publishData } = fakeRoom("u-ops");
    render(<SidePanel room={room} roomId="room-1" role="staff" canPublish={false} nameOf={nameOf} tab="chat" />);

    expect(await screen.findByText(SEND_REFUSAL_MESSAGES["observer-cannot-send"])).toBeTruthy();
    expect(screen.queryByPlaceholderText("Write a message…")).toBeNull();
    expect(publishData).not.toHaveBeenCalled();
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
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Erase the board" reaching the live board, and a mute reaching the person.
 *
 * The audit that produced this file found that `erase` deleted the
 * `board.snapshot` rows and told nobody. The strokes were still in every
 * connected browser, `Board.tsx` writes a snapshot every thirty seconds from
 * whatever it holds, so the next tick wrote the erased board back into the
 * rows that had just been deleted — and the comment in this file asserted the
 * opposite, that "the live clients are told by the event, which `Board.tsx`
 * already listens for". There was no such frame and no such listener.
 *
 * What is asserted here is therefore the wiring, not the rules — the rules are
 * `admin-moderation.test.ts`'s job:
 *
 *   1. an erase puts a frame into the room, on the board's own topic;
 *   2. it goes out AFTER the snapshots are deleted and the audit entry is
 *      written, because an erased board cannot be undone by anybody in the
 *      room and a destructive act with no trace of who ordered it is the one
 *      outcome this feature exists to prevent;
 *   3. a mute tells that one participant why, and nobody else;
 *   4. nothing here can throw: a reaped room takes no frames, and the
 *      operator must not be told their erase failed when the durable half of
 *      it succeeded.
 */

const log: string[] = [];

const db = vi.hoisted(() => ({
  studioRoom: { findUnique: vi.fn() },
}));

const sdk = vi.hoisted(() => ({
  sendData: vi.fn(),
  getParticipant: vi.fn(),
  mutePublishedTrack: vi.fn(),
}));

const h = vi.hoisted(() => ({
  can: vi.fn(),
  getStaffContext: vi.fn(),
  mutate: vi.fn(),
  removeParticipant: vi.fn(),
  endRoom: vi.fn(),
  config: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: db }));

vi.mock("@/app/admin/_lib/access", () => ({
  can: h.can,
  getStaffContext: h.getStaffContext,
  isUnmigratedSchemaError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

/**
 * `mutate` is replaced by something that actually runs the transaction body,
 * because the ordering in point 2 above is the whole fix: a test that stubbed
 * the callback out would pass with the frame sent first.
 */
vi.mock("@/app/admin/_lib/audit", () => ({
  mutate: h.mutate,
  AuditRequiredError: class extends Error {},
}));

vi.mock("@/lib/studio/provider", () => ({
  getProvider: () => ({
    removeParticipant: h.removeParticipant,
    endRoom: h.endRoom,
    ensureRoom: vi.fn(),
    issueToken: vi.fn(),
  }),
  providerRoomName: (roomId: string) => `ibgram-${roomId}`,
  readProviderConfig: h.config,
}));

vi.mock("livekit-server-sdk", () => ({
  RoomServiceClient: class {
    sendData = (...args: unknown[]) => {
      log.push("sendData");
      return sdk.sendData(...args);
    };
    getParticipant = sdk.getParticipant;
    mutePublishedTrack = sdk.mutePublishedTrack;
  },
  // The real values from `@livekit/protocol`. Spelled out rather than
  // imported so the mock does not pull the protobuf runtime into the run.
  TrackSource: { MICROPHONE: 2 },
  DataPacket_Kind: { RELIABLE: 0, LOSSY: 1 },
}));

const { moderateStudioAction } = await import("../moderation-actions");

/** The frame, as a client would read it off the channel. */
function sentFrame(call = 0) {
  const [room, data, kind, options] = sdk.sendData.mock.calls[call] as [
    string,
    Uint8Array,
    number,
    { topic?: string; destinationIdentities?: string[] },
  ];
  return { room, kind, options, body: JSON.parse(new TextDecoder().decode(data)) };
}

const sessionUpdate = vi.fn(async () => ({ count: 1 }));

beforeEach(() => {
  log.length = 0;
  vi.clearAllMocks();

  h.getStaffContext.mockResolvedValue({ userId: "staff-1", username: "ops", level: "ops" });
  h.can.mockResolvedValue(true);
  h.config.mockReturnValue({
    url: "wss://ibgram.livekit.cloud",
    apiKey: "key",
    apiSecret: "secret",
  });
  db.studioRoom.findUnique.mockResolvedValue({
    id: "room-1",
    status: "live",
    providerRoomId: "ibgram-room-1",
  });
  // Somebody is in one room at a time; LiveKit says "not found" everywhere else.
  sdk.getParticipant.mockImplementation(async (room: string) => {
    if (room !== "ibgram-room-1") throw new Error("participant not found");
    return { tracks: [{ source: 2, muted: false, sid: "TR_mic" }] };
  });

  h.mutate.mockImplementation(async (input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({
      studioEvent: {
        create: vi.fn(async () => ({})),
        deleteMany: vi.fn(async () => {
          log.push("deleteSnapshots");
          return { count: 3 };
        }),
      },
      studioRoom: { update: vi.fn(async () => ({ sessionId: "session-1" })) },
      teachingSession: { updateMany: sessionUpdate },
      studioParticipant: { updateMany: vi.fn(async () => ({})) },
    }),
  );
});

describe("erase", () => {
  const erase = () =>
    moderateStudioAction({
      roomId: "room-1",
      action: "erase",
      reason: "A third party's phone number was written on the board.",
    });

  it("puts an erase frame into the live room, reliably, on the board's topic", async () => {
    expect(await erase()).toEqual({ ok: true });

    const frame = sentFrame();
    expect(frame.room).toBe("ibgram-room-1");
    expect(frame.body.kind).toBe("board.erase");
    expect(frame.options.topic).toBe("board");
    // RELIABLE. A dropped erase is the worst outcome available: the console
    // says cleared, the audit entry says cleared, the strokes are still on a
    // child's screen.
    expect(frame.kind).toBe(0);
  });

  it("reaches every breakout too, where a visiting tutor's board would write the strokes back", async () => {
    await erase();
    expect(sdk.sendData.mock.calls.map(([room]) => room)).toEqual([
      "ibgram-room-1",
      "ibgram-room-1-b1",
      "ibgram-room-1-b2",
      "ibgram-room-1-b3",
      "ibgram-room-1-b4",
    ]);
  });

  it("goes to everybody, because a half-cleared board is two different lessons", async () => {
    await erase();
    expect(sentFrame().options.destinationIdentities).toBeUndefined();
  });

  it("carries the room's own sentence, never the operator's reason", async () => {
    /**
     * `roomNoticeFor` exists for this. The reason is written for the audit
     * trail and may name a safeguarding concern, a third party, or a
     * suspicion that is not yet a fact — none of which belongs on a
     * thirteen-year-old's screen.
     */
    await erase();
    const { body } = sentFrame();
    expect(body.notice).toBe("The board was cleared by the IBGram team.");
    expect(JSON.stringify(body)).not.toContain("phone number");
  });

  it("sends it AFTER the snapshots are deleted and the audit entry is written", async () => {
    await erase();
    expect(log).toEqual(["deleteSnapshots", ...Array(5).fill("sendData")]);
  });

  it("still reports success when the room has already been reaped", async () => {
    // Every failure here means the thing was already true: there is nobody
    // left holding the strokes. Telling the operator their erase failed would
    // have them click it again on a board that is gone.
    sdk.sendData.mockRejectedValue(new Error("room not found"));
    expect(await erase()).toEqual({ ok: true });
    expect(log).toContain("deleteSnapshots");
  });

  it("does not call the provider for a room that was never provisioned", async () => {
    // No `providerRoomId` means no live clients to tell, and no number of
    // REST calls will produce any.
    db.studioRoom.findUnique.mockResolvedValue({
      id: "room-1",
      status: "live",
      providerRoomId: null,
    });

    expect(await erase()).toEqual({ ok: true });
    expect(sdk.sendData).not.toHaveBeenCalled();
    expect(log).toEqual(["deleteSnapshots"]);
  });

  it("erases nothing when the operator lacks the capability", async () => {
    h.can.mockResolvedValue(false);
    expect(await erase()).toEqual({
      ok: false,
      message: "You do not have permission to moderate a live classroom.",
    });
    expect(log).toEqual([]);
    expect(sdk.sendData).not.toHaveBeenCalled();
  });
});

describe("mute", () => {
  const mute = () =>
    moderateStudioAction({
      roomId: "room-1",
      action: "mute",
      reason: "shouting",
      targetUserId: "user-9",
    });

  it("tells that one person why, and nobody else", async () => {
    expect(await mute()).toEqual({ ok: true });

    expect(sdk.mutePublishedTrack).toHaveBeenCalledWith("ibgram-room-1", "user-9", "TR_mic", true);
    const frame = sentFrame();
    expect(frame.body).toEqual({
      kind: "board.notice",
      notice: "Your microphone was turned off by the IBGram team. You can turn it back on.",
    });
    /**
     * Our LiveKit identity IS the user id — `provider.ts` `issueToken` — so
     * this needs no lookup. A mute announced to the whole class would be a
     * public reprimand, which is not what was asked for.
     */
    expect(frame.options.destinationIdentities).toEqual(["user-9"]);
  });

  it("reaches somebody in a breakout, and tells them there", async () => {
    sdk.getParticipant.mockImplementation(async (room: string) => {
      if (room !== "ibgram-room-1-b2") throw new Error("participant not found");
      return { tracks: [{ source: 2, muted: false, sid: "TR_mic" }] };
    });

    expect(await mute()).toEqual({ ok: true });
    expect(sdk.mutePublishedTrack).toHaveBeenCalledTimes(1);
    expect(sdk.mutePublishedTrack).toHaveBeenCalledWith("ibgram-room-1-b2", "user-9", "TR_mic", true);
    expect(sdk.sendData).toHaveBeenCalledTimes(1);
    expect(sentFrame().room).toBe("ibgram-room-1-b2");
    expect(sentFrame().options.destinationIdentities).toEqual(["user-9"]);
  });

  it("does not clear the board as a side effect", async () => {
    /**
     * A mute and an erase travel the same channel, and the day they share a
     * frame kind is the day turning somebody's microphone off destroys the
     * lesson's only record.
     */
    await mute();
    expect(sentFrame().body.kind).not.toBe("board.erase");
    expect(log).not.toContain("deleteSnapshots");
  });

  it("tells them nothing when no provider is configured", async () => {
    // Nothing was muted either, so a notice saying otherwise would be a lie
    // on the student's screen.
    h.config.mockReturnValue(null);
    expect(await mute()).toEqual({ ok: true });
    expect(sdk.sendData).not.toHaveBeenCalled();
  });
});

describe("remove and end", () => {
  it("send no frame, because the browser is gone before it could render one", async () => {
    /**
     * What those two people actually see is the refusal `decideJoin` gives
     * them when they try to come back — which is durable, and is written in
     * the same transaction as the audit entry.
     */
    await moderateStudioAction({
      roomId: "room-1",
      action: "remove",
      reason: "An adult who is not the parent joined the call.",
      targetUserId: "user-9",
    });
    await moderateStudioAction({
      roomId: "room-1",
      action: "end",
      reason: "Safeguarding concern raised by the tutor mid-lesson.",
    });

    expect(h.removeParticipant).toHaveBeenCalledWith("ibgram-room-1", "user-9");
    expect(h.endRoom).toHaveBeenCalledWith("ibgram-room-1");
    expect(sdk.sendData).not.toHaveBeenCalled();
    // Ending from the console is the class's end too, and never moves an earlier one.
    expect(sessionUpdate).toHaveBeenCalledWith({
      where: { id: "session-1", endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webhook trusts nothing it cannot verify: no provider configured means no
 * key to check a signature with, so it refuses; a bad signature is refused
 * before the body is read; only a verified event reaches the record.
 */

const state = vi.hoisted(() => ({
  configured: true,
  record: vi.fn(async () => "recorded"),
  /** The room's breakout events, newest first as the query orders them. */
  breakouts: [] as Array<{ kind: string; payload: unknown; at: Date }>,
}));

vi.mock("livekit-server-sdk", () => ({
  WebhookReceiver: class {
    constructor(
      private readonly key: string,
      private readonly secret: string,
    ) {}
    async receive(body: string, auth?: string) {
      if (auth !== `signed-by-${this.key}-${this.secret}`) throw new Error("invalid signature");
      return JSON.parse(body);
    }
  },
}));
vi.mock("@/lib/studio/provider", () => ({
  ROOM_DEPARTURE_SECONDS: 20,
  ensureProviderConfig: vi.fn(async () => undefined),
  readProviderConfig: vi.fn(() =>
    state.configured ? { url: "wss://x.livekit.cloud", apiKey: "key", apiSecret: "secret" } : null,
  ),
}));
vi.mock("@/lib/studio/presence-store", () => ({ recordPresence: state.record }));
vi.mock("@/lib/db", () => ({
  prisma: { studioEvent: { findMany: vi.fn(async () => state.breakouts) } },
}));

const { POST } = await import("../route");

function delivery(body: unknown, auth = "signed-by-key-secret") {
  return new Request("https://ibgram.com/api/webhooks/livekit/", {
    method: "POST",
    headers: { authorization: auth, "x-real-ip": "203.0.113.9" },
    body: JSON.stringify(body),
  });
}

const LEFT = {
  event: "participant_left",
  id: "EV_1",
  createdAt: 1_765_188_000,
  room: { name: "ibgram-room-1" },
  participant: { sid: "PA_1", identity: "student-1" },
};

beforeEach(() => {
  state.configured = true;
  state.breakouts = [];
  state.record.mockClear();
});

describe("POST /api/webhooks/livekit/", () => {
  it("records a verified leave", async () => {
    const res = await POST(delivery(LEFT));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: "recorded" });
    expect(state.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "left", roomId: "room-1", userId: "student-1", sid: "PA_1", eventId: "EV_1" }),
      expect.any(Date),
    );
  });

  it("refuses a body it cannot verify, and records nothing", async () => {
    const res = await POST(delivery(LEFT, "Bearer forged"));
    expect(res.status).toBe(401);
    expect(state.record).not.toHaveBeenCalled();
  });

  it("refuses everything while no LiveKit project is configured", async () => {
    state.configured = false;
    expect((await POST(delivery(LEFT))).status).toBe(503);
    expect(state.record).not.toHaveBeenCalled();
  });

  it("answers 200 to the events it does not keep, so LiveKit does not retry them", async () => {
    const res = await POST(delivery({ ...LEFT, event: "track_published" }));
    expect(await res.json()).toEqual({ ok: true, recorded: "ignored" });
    expect(state.record).not.toHaveBeenCalled();
  });

  describe("a class room that closes around a breakout (class 10:00-11:00, so past 11:00 a recorded close ends it)", () => {
    const at = (time: string) => new Date(`2026-12-08T${time}Z`);
    const finished = (time: string) => ({
      event: "room_finished",
      id: `EV_RF_${time}`,
      createdAt: at(time).getTime() / 1000,
      room: { name: "ibgram-room-1" },
    });
    /** A split opened at `time` for `minutes`, as the breakout events newest first. */
    const opened = (time: string, minutes: number) => ({
      kind: "breakout.open",
      payload: { groups: 2, endsAt: new Date(at(time).getTime() + minutes * 60_000).toISOString() },
      at: at(time),
    });
    const recalled = (time: string) => ({ kind: "breakout.recall", payload: {}, at: at(time) });

    async function closes(time: string) {
      return (await (await POST(delivery(finished(time)))).json()) as { ok: boolean; recorded: string };
    }

    it("is the split while everybody is in a group", async () => {
      // Opened 11:01, the tutor visits group 1 at 11:03:00; LiveKit closes the empty class room at 11:03:20.
      state.breakouts = [opened("11:01:00", 5)];
      expect(await closes("11:03:20")).toEqual({ ok: true, recorded: "ignored" });
      expect(state.record).not.toHaveBeenCalled();
    });

    it("is still the split when R was pressed inside LiveKit's twenty seconds, before anybody was back", async () => {
      // Visit at 11:03:00, R at 11:03:10, the room closes at 11:03:20 while everybody reloads.
      state.breakouts = [recalled("11:03:10"), opened("11:01:00", 5)];
      expect(await closes("11:03:20")).toEqual({ ok: true, recorded: "ignored" });

      // The timer running out does the same: a two-minute split ends at 11:03:15.
      state.breakouts = [opened("11:01:15", 2)];
      expect(await closes("11:03:20")).toEqual({ ok: true, recorded: "ignored" });
      expect(state.record).not.toHaveBeenCalled();
    });

    it("ends the class as usual when everybody leaves at the end, the split long over", async () => {
      // Recalled at 10:45; everybody leaves at 11:02:00 and the room closes at 11:02:20.
      state.breakouts = [recalled("10:45:00"), opened("10:40:00", 10)];
      expect(await closes("11:02:20")).toEqual({ ok: true, recorded: "recorded" });
      expect(state.record).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "finished", roomId: "room-1", breakout: false, at: at("11:02:20") }),
        expect.any(Date),
      );
    });

    it("ends it too when everybody came back from the split and then left", async () => {
      // The timer ran out at 11:05; the class came back, wrapped up and left at 11:06:30.
      state.breakouts = [opened("11:00:00", 5)];
      expect(await closes("11:06:50")).toEqual({ ok: true, recorded: "recorded" });
    });

    it("ends it when everybody says goodbye just after the split", async () => {
      // R at 10:59:30, everybody back, a quick goodbye and out by 11:00:20; the room closes at 11:00:40.
      state.breakouts = [recalled("10:59:30"), opened("10:55:00", 10)];
      expect(await closes("11:00:40")).toEqual({ ok: true, recorded: "recorded" });
      expect(state.record).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "finished", roomId: "room-1", breakout: false, at: at("11:00:40") }),
        expect.any(Date),
      );
    });

    it("ends it when there was no split at all", async () => {
      // Everybody leaves at 11:00:10 and the room closes at 11:00:30.
      expect(await closes("11:00:30")).toEqual({ ok: true, recorded: "recorded" });
    });

    it("judges a delivery that arrives fifteen seconds late by LiveKit's close time", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        // The R case arrives at 11:03:35, after the split is over, but the room emptied inside it.
        vi.setSystemTime(at("11:03:35"));
        state.breakouts = [recalled("11:03:10"), opened("11:01:00", 5)];
        expect(await closes("11:03:20")).toEqual({ ok: true, recorded: "ignored" });
        expect(state.record).not.toHaveBeenCalled();

        // The goodbye arrives at 11:00:55, and still ends the class, as of its arrival.
        vi.setSystemTime(at("11:00:55"));
        state.breakouts = [recalled("10:59:30"), opened("10:55:00", 10)];
        expect(await closes("11:00:40")).toEqual({ ok: true, recorded: "recorded" });
        expect(state.record).toHaveBeenCalledWith(expect.objectContaining({ at: at("11:00:40") }), at("11:00:55"));
      } finally {
        vi.useRealTimers();
      }
    });

    it("allows a few seconds between LiveKit's clock and ours, and no more", async () => {
      // LiveKit 4 s ahead: Visit at 11:03:00 and R at 11:03:02 by our clock, the close stamped 11:03:24.
      state.breakouts = [recalled("11:03:02"), opened("11:01:00", 5)];
      expect(await closes("11:03:24")).toEqual({ ok: true, recorded: "ignored" });

      // LiveKit 4 s behind: the split opened at 11:01:00 and the tutor visited at 11:01:03 by our clock,
      // the close stamped 11:01:19.
      state.breakouts = [opened("11:01:00", 5)];
      expect(await closes("11:01:19")).toEqual({ ok: true, recorded: "ignored" });
      expect(state.record).not.toHaveBeenCalled();

      // Ten seconds is a real departure: the tutor, who stayed in the class room, presses R at 11:00:30,
      // leaves at 11:00:40, and nobody is back before the room closes at 11:01:00.
      state.breakouts = [recalled("11:00:30"), opened("10:58:00", 10)];
      expect(await closes("11:01:00")).toEqual({ ok: true, recorded: "recorded" });
    });
  });

  it("never turns away a signed delivery, however busy the changeover", async () => {
    for (let i = 0; i < 700; i++) expect((await POST(delivery({ ...LEFT, id: `EV_${i}` }))).status).toBe(200);
  });

  it("refuses a body over the size before reading it", async () => {
    const res = await POST(
      new Request("https://ibgram.com/api/webhooks/livekit/", {
        method: "POST",
        headers: { authorization: "signed-by-key-secret", "content-length": "100000", "x-real-ip": "203.0.113.7" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(413);
  });

  it("shuts out an address that keeps posting forgeries", async () => {
    const forged = () =>
      POST(
        new Request("https://ibgram.com/api/webhooks/livekit/", {
          method: "POST",
          headers: { authorization: "Bearer forged", "x-real-ip": "198.51.100.4" },
          body: JSON.stringify(LEFT),
        }),
      );
    for (let i = 0; i < 61; i++) expect((await forged()).status).toBe(401);
    expect((await forged()).status).toBe(429);
    // Other addresses, and LiveKit's own signed deliveries, carry on.
    expect((await POST(delivery(LEFT))).status).toBe(200);
  });
});

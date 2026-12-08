import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webhook trusts nothing it cannot verify: no provider configured means no
 * key to check a signature with, so it refuses; a bad signature is refused
 * before the body is read; only a verified event reaches the record.
 */

const state = vi.hoisted(() => ({
  configured: true,
  record: vi.fn(async () => "recorded"),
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
  ensureProviderConfig: vi.fn(async () => undefined),
  readProviderConfig: vi.fn(() =>
    state.configured ? { url: "wss://x.livekit.cloud", apiKey: "key", apiSecret: "secret" } : null,
  ),
}));
vi.mock("@/lib/studio/presence-store", () => ({ recordPresence: state.record }));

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

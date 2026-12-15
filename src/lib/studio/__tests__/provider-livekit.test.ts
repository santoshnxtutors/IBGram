/**
 * @vitest-environment node
 *
 * `livekit-server-sdk` is a Node library. Under this repo's default jsdom
 * environment its signing path resolves a browser build and every `toJwt()`
 * fails with "payload must be an instance of Uint8Array" -- a crypto-runtime
 * mismatch, not a bug in the adapter. The server SDK only ever runs in Node in
 * production, so the test runs where the code runs.
 */
import { describe, expect, it } from "vitest";

import { claimsFor, type JoinGrant } from "../tokens";
import {
  getProvider,
  providerRoomName,
  ProviderUnavailable,
  ROOM_DEPARTURE_SECONDS,
  UNCONFIGURED_PROVIDER,
} from "../provider";

/**
 * The LiveKit adapter, checked by reading the tokens it signs.
 *
 * No network, no account. A LiveKit access token is a JWT whose payload is the
 * grant, so decoding it tells us exactly what the SFU will be told — which is
 * the only thing that matters here. Every rule the Studio has about who may do
 * what is ultimately a field in this payload, and the rest of
 * `src/lib/studio/` is pure precisely so that this is the one place vendor
 * behaviour enters.
 *
 * The rules below are not new. `tokens.ts` already decides them and
 * `tokens.test.ts` already covers the deciding. What these tests cover is the
 * **carrying**: that a decision survives the trip into the vendor's format.
 * That is a real and separate failure — a correct `canPublish: false` that is
 * never written into the grant is a silent, total loss of the rule, and it
 * would pass every existing test.
 */

const ENV = {
  LIVEKIT_URL: "wss://ibgram-test.livekit.cloud",
  LIVEKIT_API_KEY: "APItestkey123",
  LIVEKIT_API_SECRET: "a-secret-long-enough-to-sign-with-0123456789",
};

type Payload = {
  sub?: string;
  exp?: number;
  attributes?: Record<string, string>;
  roomConfig?: { maxParticipants?: number; emptyTimeout?: number; departureTimeout?: number };
  video?: {
    room?: string;
    roomJoin?: boolean;
    canPublish?: boolean;
    canPublishData?: boolean;
    canSubscribe?: boolean;
    roomAdmin?: boolean;
    hidden?: boolean;
    recorder?: boolean;
  };
};

/** The payload the SFU will read. Signature verification is LiveKit's job, not ours. */
function decode(jwt: string): Payload {
  const [, body] = jwt.split(".");
  if (!body) throw new Error("not a JWT");
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Payload;
}

const BASE: JoinGrant = {
  roomId: "room-abc",
  userId: "user-1",
  role: "student",
  ttlSeconds: 300,
  canPublish: true,
  canModerate: false,
  invisible: false,
};

/**
 * "Now", to the whole second — NOT a fixed calendar instant.
 *
 * This was `new Date("2026-11-14T10:00:00.000Z")`, which passed on the morning
 * it was written and failed that same afternoon: `issueToken` measures a
 * claim's remaining life against the real `Date.now()`, so once the wall clock
 * passed 10:00 every token minted here was already expired and eight tests
 * started reporting "This join link has expired" as though the provider were
 * broken.
 *
 * A test that bakes in a wall-clock instant and then asks production code what
 * time it is has a bug with a fuse on it. Truncated to the second so the value
 * is stable for the whole run and the `exp` arithmetic stays exact.
 */
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);

async function tokenFor(overrides: Partial<JoinGrant> = {}): Promise<Payload> {
  const grant = { ...BASE, ...overrides };
  const provider = getProvider(ENV);
  const jwt = await provider.issueToken(grant, claimsFor(grant, NOW));
  return decode(jwt);
}

describe("without credentials", () => {
  it("refuses every method rather than failing deeper", async () => {
    const provider = getProvider({});
    await expect(provider.ensureRoom("room-abc")).rejects.toBeInstanceOf(ProviderUnavailable);
    await expect(provider.issueToken(BASE, claimsFor(BASE, NOW))).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
    expect(provider).toBe(UNCONFIGURED_PROVIDER);
  });

  it("names the missing variables, so the fix is obvious", async () => {
    const provider = getProvider({ LIVEKIT_URL: ENV.LIVEKIT_URL });
    await expect(provider.ensureRoom("room-abc")).rejects.toThrow(/LIVEKIT_API_KEY/);
  });
});

describe("the room name", () => {
  it("is prefixed, so a shared LiveKit project cannot collide with a live class", () => {
    expect(providerRoomName("room-abc")).toBe("ibgram-room-abc");
  });

  it("binds the token to the room in the CLAIMS, not to any room the caller names", async () => {
    /**
     * The room binding, at the vendor boundary.
     *
     * `tokens.ts` binds a grant to one room; this asserts the adapter does not
     * quietly widen that. A token minted for room A that the SFU accepts in
     * room B would let anybody with one valid class link walk into every other
     * lesson running at that moment — the worst available bug in this system,
     * and invisible from any screen.
     */
    const payload = await tokenFor({ roomId: "room-abc" });
    expect(payload.video?.room).toBe("ibgram-room-abc");
    expect(payload.video?.roomJoin).toBe(true);
  });
});

describe("what the token grants", () => {
  it("carries the identity, so presence maps to a person without a second lookup", async () => {
    expect((await tokenFor({ userId: "user-42" })).sub).toBe("user-42");
  });

  it("lets an ordinary participant publish", async () => {
    const video = (await tokenFor({ canPublish: true })).video;
    expect(video?.canPublish).toBe(true);
    expect(video?.canSubscribe).toBe(true);
  });

  it("FORBIDS an invisible observer from publishing", async () => {
    /**
     * The rule this whole file is here for.
     *
     * An observer who could publish would appear — camera, microphone or a
     * data message — inside a lesson they are supposed to be watching unseen.
     * That turns a logged, accountable read into a surprise presence in a
     * child's lesson, which is a different thing entirely from the capability
     * that was granted.
     *
     * `canPublishData` is asserted alongside `canPublish` because they are
     * separate LiveKit permissions: granting data alone would still let an
     * observer send chat into the room.
     */
    const video = (await tokenFor({ invisible: true, canPublish: false })).video;
    expect(video?.canPublish).toBe(false);
    expect(video?.canPublishData).toBe(false);
  });

  it("hides an invisible observer at the SFU, not in our UI", async () => {
    // A client-side filter is one checkbox away from being wrong, and the
    // person it would be wrong about cannot tell.
    expect((await tokenFor({ invisible: true, canPublish: false })).video?.hidden).toBe(true);
    expect((await tokenFor({ invisible: false })).video?.hidden).toBe(false);
  });

  it("gives room admin to nobody, not even the moderating tutor", async () => {
    // roomAdmin makes a browser JWT a RoomService API key: list the hidden
    // observer, remove or blind them, send sender-less "IBGram" board frames.
    // Moderation runs server-side with the API secret instead.
    expect((await tokenFor({ role: "tutor", canModerate: true })).video?.roomAdmin).toBe(false);
    expect((await tokenFor({ canModerate: false })).video?.roomAdmin).toBe(false);
  });

  it("signs the role into the participant's attributes, so peers can trust it", async () => {
    expect((await tokenFor({ role: "tutor", canModerate: true })).attributes?.role).toBe("tutor");
    expect((await tokenFor({ role: "student" })).attributes?.role).toBe("student");
  });

  it("carries the room's own settings, so a room re-created on connect keeps its cap", async () => {
    /**
     * Five seats: the tutor, the student, a parent, a member of staff who has
     * stepped in, and the hidden observer, who takes one like anybody else.
     *
     * `joinStudio` asks LiveKit for the room on a class's first join only. A
     * room reaped once it stood empty is re-created by the next connect, from
     * the token — and without these it would come back with LiveKit's
     * default: no participant cap at all.
     *
     * The departure timeout is set rather than left to LiveKit's default
     * because the webhook relies on it: the class room closes that long after
     * everybody leaves it for breakouts, and that is not the class ending.
     */
    expect((await tokenFor()).roomConfig).toMatchObject({
      maxParticipants: 5,
      emptyTimeout: 600,
      departureTimeout: ROOM_DEPARTURE_SECONDS,
    });
    expect(ROOM_DEPARTURE_SECONDS).toBe(20);
  });

  it("never grants the recorder right", async () => {
    // §5.7.8 is a decision, not a missing feature, so it is refused at the
    // token rather than left to a UI that does not offer the button.
    for (const grant of [{ canModerate: true }, { invisible: true, canPublish: false }, {}]) {
      expect((await tokenFor(grant)).video?.recorder).toBeFalsy();
    }
  });
});

describe("expiry", () => {
  it("expires with the claims, not on a constant of its own", async () => {
    const payload = await tokenFor({ ttlSeconds: 300 });
    const issued = Math.floor(NOW.getTime() / 1000);
    /**
     * The TTL is computed from the claim's remaining life, so a token minted
     * from a claim issued earlier is SHORTER, never refreshed back to the full
     * window. Asserted as a ceiling rather than an equality because the clock
     * moves between `claimsFor` and signing.
     */
    expect(payload.exp).toBeLessThanOrEqual(issued + 301);
    expect(payload.exp).toBeGreaterThan(issued);
  });

  it("refuses to sign an already-expired claim instead of minting a dead token", async () => {
    /**
     * A dead token is worse than a refusal: the person sees a connection
     * failure from LiveKit with no sentence they can act on, rather than
     * "ask for a new link".
     */
    /**
     * Built from the REAL clock, not from the fixed `NOW` above.
     *
     * `issueToken` measures a claim's remaining life against `Date.now()`,
     * which is correct — what matters is how long the token has left when it
     * is handed over, not how long it had when the claim was made. So a claim
     * dated ten minutes before a fixed `NOW` is only expired if that `NOW` has
     * actually passed. The first version of this test used the fixture date
     * and quietly passed or failed depending on the hour it was run.
     */
    const stale = claimsFor(BASE, new Date(Date.now() - 10 * 60_000));
    await expect(getProvider(ENV).issueToken(BASE, stale)).rejects.toThrow(/expired/i);
  });
});

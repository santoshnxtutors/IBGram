import "server-only";

/**
 * This module holds the API secret and signs tokens with it, so it must never
 * reach a browser bundle. `server-only` makes that a build error rather than a
 * code-review habit.
 *
 * It is not a theoretical risk: the LiveKit SDK itself prints "You should not
 * include your API secret in your web client bundle" when it detects a
 * browser-like global, which is how this was noticed — the test suite's jsdom
 * environment tripped the SDK's own warning. A classroom page is a client
 * component two imports away from here, and the shape that leaks is somebody
 * importing `providerStatus()` into a component to show a badge.
 *
 * Tests are unaffected: `vitest.config.ts` aliases `server-only` to a stub.
 */

/**
 * The media plane adapter — the one piece of Phase 11 that needs a credential.
 *
 * Everything else in `src/lib/studio/` is pure and tested without an account:
 * who may join (`tokens.ts`), what the room saw (`attendance.ts`), what to
 * drop when the link is tight (`quality.ts`). This file is the seam where an
 * approved grant becomes a signed token the provider will accept.
 *
 * ## Why the rest of the Studio talks to an interface
 *
 * §5.7.2 chose LiveKit Cloud to start, self-hostable later, and §5.7's
 * capacity note says the move between them is a config change because the SDK
 * and the room semantics are identical. That stays true only while the rest of
 * the Studio talks to `StudioProvider` rather than to a vendor, so the LiveKit
 * adapter at the bottom of this file is the one place the SDK signs anything.
 *
 * ## Where the credentials come from
 *
 * The integrations hub's encrypted `livekit` row first, `LIVEKIT_*` from the
 * environment second: the order `src/lib/gsc/credentials.ts` uses, so rotating
 * the key in the console changes what the Studio signs with. The row is used
 * only whole (URL, key and secret together) and only while it is not switched
 * off. A server with no `INTEGRATION_ENCRYPTION_KEY` never touches the store,
 * and one with no `livekit` row runs on the environment exactly as it did
 * before the hub.
 *
 * ## It fails closed, loudly
 *
 * A Studio with no provider must not silently appear to work. A room that
 * "opens" and then has no media is worse than one that refuses: the tutor
 * waits, the family waits, and nothing says why. `providerStatus()` is what
 * the admin wall and the pre-flight check read so the refusal is visible
 * before anybody schedules a lesson around it.
 */
import type { JoinGrant, TokenClaims } from "./tokens";

export type ProviderConfig = {
  /** e.g. wss://<project>.livekit.cloud */
  url: string;
  apiKey: string;
  apiSecret: string;
};

export type ProviderStatus =
  | { configured: true; url: string }
  | { configured: false; missing: string[]; message: string };

/**
 * The environment variables the Studio falls back to.
 *
 * Named once so the hub's LiveKit card (`envNames` in
 * `src/lib/integrations/providers.ts`) and the deploy checklist agree on the
 * spelling.
 */
export const PROVIDER_ENV = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"] as const;

function fromEnv(env: Record<string, string | undefined>): ProviderConfig | null {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  return { url, apiKey, apiSecret };
}

/**
 * The hub's row as last read, or null when there is none to use.
 *
 * ponytail: a process-wide snapshot, because every caller of this module reads
 * synchronously and the row is a database read. Each read returns what the
 * previous refresh found and starts the next one, so a rotation reaches the
 * Studio one read late, and the first read after a restart can see only
 * `.env`. A caller that can await closes both gaps by awaiting
 * `refreshProviderConfig()` first; the upgrade is for every caller to do so.
 */
let stored: ProviderConfig | null = null;
let reading: Promise<ProviderConfig | null> | null = null;
/** When the row was last read successfully; 0 means never since this process started. */
let loadedAt = 0;
/**
 * A rotation in the hub reaches the Studio within this long. Without it every
 * synchronous read started a database query — one per join, poll and health
 * check — to learn something that changes a few times a year.
 */
const REFRESH_EVERY_MS = 60_000;

/** Read the hub's `livekit` row again. The synchronous readers see the result. */
export function refreshProviderConfig(): Promise<ProviderConfig | null> {
  // With no key nothing in the store can be decrypted, so the store is not
  // even imported: a server running on `.env` alone pays nothing for this.
  if (!process.env.INTEGRATION_ENCRYPTION_KEY?.trim()) {
    stored = null;
    return Promise.resolve(null);
  }
  reading ??= (async () => {
    try {
      // Lazy, as in `src/lib/gsc/credentials.ts`: the store pulls in Prisma,
      // which nothing else in this module needs.
      const { loadIntegration } = await import("@/lib/integrations/store");
      const row = await loadIntegration("livekit");
      const url = row?.config.url?.trim();
      const apiKey = row?.secrets.apiKey?.trim();
      const apiSecret = row?.secrets.apiSecret?.trim();
      // All three from the row or none of them. A hub key with an env URL is a
      // token for one project handed to the address of another, and a URL with
      // no scheme is one no browser can open. Either way `.env` is used.
      stored = url && apiKey && apiSecret && /^(wss?|https?):\/\//i.test(url) ? { url, apiKey, apiSecret } : null;
      loadedAt = Date.now();
    } catch {
      // The database did not answer. Keep the last good read rather than move
      // a live class onto whatever `.env` holds; the next read tries again.
    } finally {
      reading = null;
    }
    return stored;
  })();
  return reading;
}

// Begun at import, so the first request after a restart usually finds the row
// already read. Usually: awaiting `refreshProviderConfig()` is the guarantee.
void refreshProviderConfig();

export function readProviderConfig(
  env: Record<string, string | undefined> = process.env,
): ProviderConfig | null {
  if (Date.now() - loadedAt > REFRESH_EVERY_MS) void refreshProviderConfig();
  return stored ?? fromEnv(env);
}

/**
 * Make sure the hub's row has been read, and read recently.
 *
 * The synchronous readers return whatever the last read found, so the first
 * join after a restart could sign with `.env` even when an operator had rotated
 * the key in the hub — and if the old key was revoked, that join failed. Every
 * caller that can await does this first; it costs one read a minute at most.
 *
 * A stale snapshot is read again here too, not left to the next synchronous
 * read. Otherwise a join's first read (the address) started the refresh and its
 * second (the signing key) saw the result: after the hub moved to another
 * LiveKit project, the browser was sent to the old server with a token signed
 * by the new project's key, and the old server refused it.
 */
export async function ensureProviderConfig(): Promise<void> {
  if (loadedAt === 0 || Date.now() - loadedAt > REFRESH_EVERY_MS) await refreshProviderConfig();
}

export function providerStatus(env: Record<string, string | undefined> = process.env): ProviderStatus {
  const config = readProviderConfig(env);
  if (config) return { configured: true, url: config.url };
  const missing = PROVIDER_ENV.filter((key) => !env[key]?.trim());
  return {
    configured: false,
    missing: [...missing],
    message:
      `The Studio has no media provider configured (${missing.join(", ")} not set), so rooms cannot carry ` +
      `audio or video. Everything else — the board, chat, notes, attendance — still works. ` +
      `Create a LiveKit project and put its credentials in the integrations hub.`,
  };
}

/** Thrown rather than returned: a caller must not be able to ignore this. */
export class ProviderUnavailable extends Error {}

/**
 * What a media provider must implement.
 *
 * Deliberately small. Everything that can be decided without the vendor is
 * decided before a call reaches here, so swapping LiveKit Cloud for a
 * self-hosted fleet — or for another SFU entirely — is one implementation of
 * four methods.
 */
export type StudioProvider = {
  /** Create or return the provider's room for this StudioRoom id. */
  ensureRoom(roomId: string): Promise<{ providerRoomId: string }>;
  /**
   * Turn an approved grant into a token the client can connect with.
   * `displayName` is what the others see on this person's tile; the identity
   * stays the user id.
   */
  issueToken(grant: JoinGrant, claims: TokenClaims, displayName?: string): Promise<string>;
  /** Remove somebody from the live room. The DB row is the caller's job. */
  removeParticipant(providerRoomId: string, userId: string): Promise<void>;
  /** End the room for everybody. */
  endRoom(providerRoomId: string): Promise<void>;
};

/**
 * The provider used when none is configured.
 *
 * Every method throws. It exists so the absence is a loud, specific error at
 * the point of use rather than a null dereference three frames away — and so
 * the surfaces can be built, rendered and reviewed today without an account.
 */
/**
 * The message a refusal carries.
 *
 * Computed once and narrowed here rather than at each call site: calling
 * `providerStatus()` twice gives TypeScript two unrelated unions and it
 * cannot narrow across them, which is a real signal — two calls could also
 * disagree if the environment changed between them.
 */
function refusalMessage(): string {
  const status = providerStatus();
  return status.configured
    ? "The media provider rejected the request."
    : status.message;
}

export const UNCONFIGURED_PROVIDER: StudioProvider = {
  async ensureRoom() {
    throw new ProviderUnavailable(refusalMessage());
  },
  async issueToken() {
    throw new ProviderUnavailable(refusalMessage());
  },
  async removeParticipant() {
    throw new ProviderUnavailable(refusalMessage());
  },
  async endRoom() {
    throw new ProviderUnavailable(refusalMessage());
  },
};


/* -------------------------------------------------------------------------- */
/* The LiveKit implementation                                                 */
/* -------------------------------------------------------------------------- */

/**
 * `livekit-server-sdk` is imported lazily, inside the methods.
 *
 * A top-level import pulls the SDK and its protobuf runtime into every module
 * graph that touches `@/lib/studio` — including `tokens.ts` and `quality.ts`,
 * which are pure, tested without an account, and imported by client-adjacent
 * code. It also drags protobuf into the Edge bundle if a proxy or middleware
 * ever reaches this file, which is how the G11 upload gate hung the proxy
 * compile earlier in this build.
 *
 * Node caches a resolved module, so the cost is once per process.
 */
async function sdk() {
  return import("livekit-server-sdk");
}

/**
 * LiveKit's room name, derived from our `StudioRoom.id`.
 *
 * Prefixed rather than used bare so that a LiveKit project shared with
 * anything else — a staging deploy, a spike, an agent demo — cannot collide
 * with a live class. The prefix is also what makes an orphaned room obvious in
 * LiveKit's own dashboard.
 */
export function providerRoomName(roomId: string): string {
  return `ibgram-${roomId}`;
}

/**
 * How long LiveKit keeps a room open after the last person in it leaves.
 *
 * LiveKit's own default, set here so it is a number this app knows. The class
 * room empties whenever everybody is in a breakout, and LiveKit closes it this
 * long after the tutor leaves it for a group: the webhook
 * (`/api/webhooks/livekit`) uses it to tell that closing from the class ending.
 * The next connect re-creates the room from the token's settings.
 */
export const ROOM_DEPARTURE_SECONDS = 20;

/**
 * Every room's settings, whether `createRoom` makes it or a token's first
 * connect does (see `issueToken`).
 */
const ROOM_SETTINGS = {
  /**
   * Ten minutes for the first person to arrive before LiveKit reclaims a
   * room nobody joined. Once somebody has been in it, `departureTimeout`
   * decides instead.
   */
  emptyTimeout: 10 * 60,
  departureTimeout: ROOM_DEPARTURE_SECONDS,
  /**
   * Five: tutor, student, one parent, one member of staff who has stepped in,
   * and one hidden observer. LiveKit counts the observer like anybody else, so
   * leaving them out means a class being watched refuses the person stepping
   * in. A class with more people in it than that is not a class, and an
   * unbounded room is how a leaked token turns one lesson into a broadcast.
   */
  maxParticipants: 5,
};

function liveKitProvider(config: ProviderConfig): StudioProvider {
  const roomService = async () => {
    const { RoomServiceClient } = await sdk();
    // The REST API is https, while clients connect over wss. Same host.
    const httpUrl = config.url.replace(/^ws/, "http");
    return new RoomServiceClient(httpUrl, config.apiKey, config.apiSecret);
  };

  return {
    async ensureRoom(roomId) {
      const name = providerRoomName(roomId);
      const client = await roomService();
      try {
        await client.createRoom({ name, ...ROOM_SETTINGS });
      } catch (error) {
        /**
         * `createRoom` is idempotent in practice — LiveKit returns the
         * existing room rather than erroring — but a race between two tutors
         * pressing Join at once must not surface as a failure to either. Any
         * error is retried as a read; if the room genuinely is not there, the
         * read throws and the caller sees that instead.
         */
        const rooms = await client.listRooms([name]);
        if (rooms.length === 0) throw error;
      }
      return { providerRoomId: name };
    },

    async issueToken(grant, claims, displayName) {
      const { AccessToken, RoomConfiguration } = await sdk();

      /**
       * The TTL comes from the claims, not from a constant here.
       *
       * `claimsFor()` already decided it from the grant, and `decideJoin()`
       * decided the grant. Re-deciding it at the vendor boundary is how a
       * 5-minute token quietly becomes a 6-hour one because two places
       * disagreed — so this computes the remaining life of the claim we were
       * handed and refuses a claim that is already dead.
       */
      const ttlSeconds = claims.exp - Math.floor(Date.now() / 1000);
      if (ttlSeconds <= 0) {
        throw new ProviderUnavailable(
          "This join link has expired. Ask for a new one from the class page.",
        );
      }

      const token = new AccessToken(config.apiKey, config.apiSecret, {
        // LiveKit's participant identity. Ours is the user id, so presence
        // events map back to a person without a second lookup.
        identity: claims.sub,
        // What the others see on this tile. Signed here, so a client cannot
        // rename itself; without it every tile showed the raw user id.
        name: displayName?.trim() || undefined,
        ttl: ttlSeconds,
        /**
         * The role, signed, so a browser can tell the tutor's frames from a
         * student's (`fromTutor` in `moderation.ts`). A participant cannot
         * rewrite its own attributes without `canUpdateOwnMetadata`, which is
         * never granted.
         */
        attributes: { role: grant.role },
      });

      /**
       * The room's settings ride in the token. `joinStudio` never asks LiveKit
       * for the room: the first connect creates it from these, and so does
       * the next connect after it was reaped (`ROOM_DEPARTURE_SECONDS` after
       * it emptied) — with the same cap, not LiveKit's unbounded default.
       */
      token.roomConfig = new RoomConfiguration(ROOM_SETTINGS);

      token.addGrant({
        room: providerRoomName(claims.room),
        roomJoin: true,
        /**
         * Publishing is the grant's decision, carried through verbatim.
         *
         * An invisible observer has `canPublish: false`, and this is the line
         * that makes that true in the room rather than in the UI. A publishing
         * observer would appear in a lesson they are supposed to be watching
         * unseen — which turns a logged, accountable read into a surprise
         * presence in somebody's class. `tokens.test.ts` breaks this rule on
         * purpose to confirm the ban is tested.
         */
        canPublish: grant.canPublish,
        canPublishData: grant.canPublish,
        canSubscribe: true,
        /**
         * Nobody, not even the tutor. `roomAdmin` turns this browser JWT into a
         * RoomService API credential: list the room (the invisible observer
         * included), remove or blind anyone, and SendData packets with no
         * sender, which the board accepts as IBGram's own. Every moderation
         * act — mute, remove, end, erase — already runs server-side with the
         * API secret, so no client needs it.
         */
        roomAdmin: false,
        /**
         * `hidden` keeps an observer out of the participant list the others
         * are shown, which is what `invisible` means. Enforced by the SFU, not
         * by our client — a client-side filter is a checkbox away from being
         * wrong.
         */
        hidden: grant.invisible,
        /** Nobody records. §5.7.8 is a decision, so it is refused at the token. */
        recorder: false,
      });

      return token.toJwt();
    },

    async removeParticipant(providerRoomId, userId) {
      const client = await roomService();
      try {
        await client.removeParticipant(providerRoomId, userId);
      } catch {
        /**
         * Already gone is the outcome we wanted.
         *
         * Removal is used when somebody has misbehaved or a class has ended,
         * and both callers follow it with a database write. Throwing because
         * the person had already disconnected would abort that write and leave
         * the row saying they are still in the room.
         */
      }
    },

    async endRoom(providerRoomId) {
      const client = await roomService();
      try {
        await client.deleteRoom(providerRoomId);
      } catch {
        // Same reasoning: a room that has already timed out is ended.
      }
    },
  };
}

/**
 * Get the configured provider, or the one that refuses.
 *
 * `readProviderConfig` is the only gate. With credentials this returns the
 * LiveKit adapter; without them, the provider whose every method throws a
 * sentence naming the missing variables — because a Studio that silently
 * appears to work is worse than one that refuses.
 */
export function getProvider(env: Record<string, string | undefined> = process.env): StudioProvider {
  const config = readProviderConfig(env);
  if (!config) return UNCONFIGURED_PROVIDER;
  return liveKitProvider(config);
}

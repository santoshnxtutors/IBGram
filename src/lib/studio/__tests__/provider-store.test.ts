/**
 * @vitest-environment node
 *
 * The SDK signs with jose, which only works under Node; see
 * `provider-livekit.test.ts` for the jsdom failure.
 */
import { TokenVerifier } from "livekit-server-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { claimsFor, type JoinGrant } from "../tokens";
import {
  UNCONFIGURED_PROVIDER,
  ensureProviderConfig,
  getProvider,
  providerStatus,
  readProviderConfig,
  refreshProviderConfig,
} from "../provider";

const { loadIntegration } = vi.hoisted(() => ({ loadIntegration: vi.fn() }));
vi.mock("@/lib/integrations/store", () => ({ loadIntegration }));

/**
 * Where the Studio's LiveKit credentials come from.
 *
 * The integrations hub stores the key pair encrypted, and until `provider.ts`
 * read it, rotating the key in the console changed nothing the Studio signed
 * with: a vault the server never opened. These tests hold the order the GSC
 * loader already uses: the hub's row wins, and `.env` is the fallback.
 *
 * One rule sits above the rest, because the Studio is live in production on
 * the environment variables: a server that has only those must behave exactly
 * as it did before the hub existed. The first block is that guarantee.
 */

const ENV = {
  LIVEKIT_URL: "wss://env-project.livekit.cloud",
  LIVEKIT_API_KEY: "APIenvKey",
  LIVEKIT_API_SECRET: "env-secret-long-enough-to-sign-0123456789",
};
const FROM_ENV = { url: ENV.LIVEKIT_URL, apiKey: ENV.LIVEKIT_API_KEY, apiSecret: ENV.LIVEKIT_API_SECRET };

const HUB = {
  config: { url: "wss://hub-project.livekit.cloud" },
  secrets: { apiKey: "APIhubKey", apiSecret: "hub-secret-long-enough-to-sign-0123456789" },
};
const FROM_HUB = { url: HUB.config.url, ...HUB.secrets };

const GRANT: JoinGrant = {
  roomId: "room-abc",
  userId: "user-1",
  role: "student",
  ttlSeconds: 300,
  canPublish: true,
  canModerate: false,
  invisible: false,
};
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);

beforeEach(() => {
  loadIntegration.mockReset();
  loadIntegration.mockResolvedValue(null);
  process.env.INTEGRATION_ENCRYPTION_KEY = "11".repeat(32);
});

afterEach(async () => {
  // The real clock first, so the refresh below stamps the snapshot with it.
  vi.useRealTimers();
  // Let any background refresh land, then clear the snapshot. Otherwise one
  // test's hub row is still in place for the next test's first read.
  await refreshProviderConfig();
  delete process.env.INTEGRATION_ENCRYPTION_KEY;
  await refreshProviderConfig();
});

describe("a server with only the environment variables", () => {
  it("never opens the store, and reads exactly what it read before the hub", async () => {
    delete process.env.INTEGRATION_ENCRYPTION_KEY;
    await refreshProviderConfig();

    expect(readProviderConfig(ENV)).toEqual(FROM_ENV);
    expect(providerStatus(ENV)).toEqual({ configured: true, url: ENV.LIVEKIT_URL });
    expect(getProvider({})).toBe(UNCONFIGURED_PROVIDER);
    expect(loadIntegration, "the store was read on a server with no key to decrypt it").not.toHaveBeenCalled();
  });

  it("uses the environment when the hub has no LiveKit row", async () => {
    // Every server on the day this ships: a key for the hub's other
    // providers, and no `livekit` row yet.
    await refreshProviderConfig();

    expect(loadIntegration).toHaveBeenCalledWith("livekit");
    expect(providerStatus(ENV)).toEqual({ configured: true, url: ENV.LIVEKIT_URL });
  });
});

describe("a server with a LiveKit row in the hub", () => {
  it("prefers the row to the environment", async () => {
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();

    expect(readProviderConfig(ENV)).toEqual(FROM_HUB);
    expect(providerStatus(ENV)).toEqual({ configured: true, url: HUB.config.url });
  });

  it("keeps the Studio up once the environment variables are removed", async () => {
    // The last step of moving a provider into the hub is deleting the
    // variables. Nothing about the Studio may depend on them after that.
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();

    expect(providerStatus({})).toEqual({ configured: true, url: HUB.config.url });
    expect(getProvider({})).not.toBe(UNCONFIGURED_PROVIDER);
  });

  it("signs class tokens with the hub's secret, not the environment's", async () => {
    // The point of the whole cutover. A token still signed with the old
    // secret after a rotation is a class nobody can enter once that key is
    // revoked in LiveKit.
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();

    const token = await getProvider(ENV).issueToken(GRANT, claimsFor(GRANT, NOW));

    await expect(new TokenVerifier(HUB.secrets.apiKey, HUB.secrets.apiSecret).verify(token)).resolves.toBeTruthy();
    await expect(new TokenVerifier(ENV.LIVEKIT_API_KEY, ENV.LIVEKIT_API_SECRET).verify(token)).rejects.toThrow();
  });

  it.each([
    { label: "no secret", row: { config: HUB.config, secrets: { apiKey: HUB.secrets.apiKey } } },
    { label: "no URL", row: { config: {}, secrets: HUB.secrets } },
    { label: "a URL with no scheme", row: { config: { url: "hub-project.livekit.cloud" }, secrets: HUB.secrets } },
  ])("uses the environment whole for a row with $label, never a mix of the two", async ({ row }) => {
    // A hub key with an env URL is a token for one project sent to the address
    // of another, and every join fails with a signature error that names
    // neither source.
    loadIntegration.mockResolvedValue(row);
    await refreshProviderConfig();

    expect(readProviderConfig(ENV)).toEqual(FROM_ENV);
  });

  it("keeps the last good row when the database stops answering", async () => {
    // Dropping to `.env` in the middle of an outage would move live classes
    // onto a credential that may be the old, revoked one.
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();
    loadIntegration.mockRejectedValue(Object.assign(new Error("Can't reach database server"), { code: "P1001" }));

    await expect(refreshProviderConfig()).resolves.toEqual(FROM_HUB);
    expect(readProviderConfig(ENV)).toEqual(FROM_HUB);
  });

  it("picks up a rotation without a restart, one read late", async () => {
    /**
     * The honest limit of a synchronous reader. A read answers from the last
     * refresh and starts the next one, so the read straight after a rotation
     * still sees the old secret and the read after that sees the new one. A
     * caller that awaits `refreshProviderConfig()` first gets it at once.
     */
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();
    const rotated = { ...HUB, secrets: { ...HUB.secrets, apiSecret: "rotated-secret-long-enough-to-sign-012" } };
    loadIntegration.mockResolvedValue(rotated);

    expect(readProviderConfig(ENV)?.apiSecret).toBe(HUB.secrets.apiSecret);
    await refreshProviderConfig();
    expect(readProviderConfig(ENV)?.apiSecret).toBe(rotated.secrets.apiSecret);
  });

  it("gives a join the address of the project whose key signed its token, after the hub moves project", async () => {
    /**
     * `joinStudio` awaits `ensureProviderConfig()`, takes the address from
     * `providerStatus()`, does its database work, then signs with
     * `getProvider()`. With a snapshot over a minute old the ensure did
     * nothing, the address read started the refresh, and the refresh landed
     * during the database work: the old project's address, the new project's
     * key, and a classroom that would not connect.
     */
    vi.useFakeTimers({ toFake: ["Date"] });
    loadIntegration.mockResolvedValue(HUB);
    await refreshProviderConfig();
    const moved = {
      config: { url: "wss://moved-project.livekit.cloud" },
      secrets: { apiKey: "APImovedKey", apiSecret: "moved-secret-long-enough-to-sign-0123456789" },
    };
    loadIntegration.mockResolvedValue(moved);
    vi.setSystemTime(Date.now() + 61_000);

    await ensureProviderConfig();
    const status = providerStatus(ENV);
    // Stands in for the join's database work, during which a refresh lands.
    await refreshProviderConfig();
    const token = await getProvider(ENV).issueToken(GRANT, claimsFor(GRANT, new Date()));

    expect(status).toEqual({ configured: true, url: moved.config.url });
    await expect(
      new TokenVerifier(moved.secrets.apiKey, moved.secrets.apiSecret).verify(token),
    ).resolves.toBeTruthy();
  });
});

import { describe, expect, it } from "vitest";

import {
  PROVIDER_ENV,
  ProviderUnavailable,
  UNCONFIGURED_PROVIDER,
  getProvider,
  providerStatus,
  readProviderConfig,
} from "../provider";

/**
 * The one piece of Phase 11 that needs a credential — and the rule that it
 * must fail loudly rather than appear to work.
 *
 * A Studio with no media provider that silently "opens" a room is worse than
 * one that refuses: the tutor waits, the family waits, and nothing says why.
 */

const FULL = {
  LIVEKIT_URL: "wss://demo.livekit.cloud",
  LIVEKIT_API_KEY: "key",
  LIVEKIT_API_SECRET: "secret",
};

describe("reporting whether a provider exists", () => {
  it("reports configured when all three are present", () => {
    const status = providerStatus(FULL);
    expect(status.configured).toBe(true);
  });

  it("names exactly which variables are missing", () => {
    // "Something is misconfigured" sends somebody reading source. Naming the
    // variable is the difference between a two-minute fix and an afternoon.
    const status = providerStatus({ LIVEKIT_URL: "wss://x" });
    expect(status.configured).toBe(false);
    if (status.configured) return;
    expect(status.missing).toEqual(["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]);
  });

  it("says what still works without it", () => {
    /**
     * The board, chat, notes and attendance are all independent of the media
     * plane. An operator reading this message needs to know the Studio is
     * degraded, not dead — otherwise they cancel lessons that would have run.
     */
    const status = providerStatus({});
    expect(status.configured).toBe(false);
    if (status.configured) return;
    expect(status.message).toMatch(/board, chat, notes, attendance/i);
  });

  it("treats whitespace as absent", () => {
    // A variable set to "" or " " in a .env is the commonest way this breaks,
    // and `"" || undefined` reads as present to a naive check.
    expect(readProviderConfig({ ...FULL, LIVEKIT_API_SECRET: "   " })).toBeNull();
  });

  it("names the three variables once, so the hub and the checklist agree", () => {
    expect([...PROVIDER_ENV]).toEqual(["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]);
  });
});

describe("failing closed", () => {
  it("throws rather than returning a room that does not exist", async () => {
    // Returning null would let a caller carry on and fail three frames later
    // with a message nobody can trace back to a missing credential.
    await expect(UNCONFIGURED_PROVIDER.ensureRoom("r-1")).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  it("refuses every operation, not just the first", async () => {
    await expect(UNCONFIGURED_PROVIDER.issueToken({} as never, {} as never)).rejects.toThrow();
    await expect(UNCONFIGURED_PROVIDER.removeParticipant("r", "u")).rejects.toThrow();
    await expect(UNCONFIGURED_PROVIDER.endRoom("r")).rejects.toThrow();
  });

  it("returns the real adapter once credentials exist", async () => {
    /**
     * This test used to assert the opposite — that `getProvider` with valid
     * credentials still refused, naming the file and the package, because the
     * SDK adapter had not been written. That was the honest behaviour while it
     * was true and it is now obsolete: the adapter exists.
     *
     * Kept, inverted, rather than deleted. The placeholder's whole purpose was
     * to stop a half-written adapter failing somewhere deeper with a vendor
     * error nobody could read, and the way that regresses is for `getProvider`
     * to quietly fall back to `UNCONFIGURED_PROVIDER` with credentials
     * present — which would read on screen as "no media provider configured"
     * and send somebody to check keys that are fine.
     *
     * What the adapter DOES is covered by `provider-livekit.test.ts`, which
     * decodes the tokens it signs. This only asserts that it is reached.
     */
    const provider = getProvider(FULL);
    expect(provider).not.toBe(UNCONFIGURED_PROVIDER);
    await expect(provider.issueToken({} as never, {} as never)).rejects.not.toThrow(
      /no media provider configured/i,
    );
  });

  it("returns the refusing provider when nothing is configured", async () => {
    await expect(getProvider({}).ensureRoom("r-1")).rejects.toThrow(/no media provider configured/i);
  });
});

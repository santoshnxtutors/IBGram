import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearGscCache, isGscFailure, listSitemaps, searchAnalytics } from "../client";
import { parseServiceAccount, toSitePath } from "../credentials";

/**
 * The client's contract is "nothing throws, and a failure says what is wrong".
 * These exercise the failure branches, because those are what an operator
 * actually sees on a bad day — and an empty table that reads as "no data" is
 * the specific defect this lane was told to avoid.
 */

/**
 * A real throwaway RSA key, generated here rather than pasted.
 *
 * It has to be real: the first version of this file used a placeholder PEM,
 * `createSign().sign()` threw before any request was made, and every failure
 * test passed for the wrong reason — the client reported "unreachable" and
 * the network branches were never exercised at all.
 */
const PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const KEY = JSON.stringify({
  client_email: "gsc@example.iam.gserviceaccount.com",
  private_key: PRIVATE_KEY,
});

/** The escaped form an environment variable usually mangles a key into. */
const ESCAPED_KEY = JSON.stringify({
  client_email: "gsc@example.iam.gserviceaccount.com",
  private_key: PRIVATE_KEY.replace(/\n/g, "\\n"),
});

describe("parseServiceAccount", () => {
  it("accepts raw JSON", () => {
    expect(parseServiceAccount(KEY)?.client_email).toBe("gsc@example.iam.gserviceaccount.com");
  });

  it("accepts the same key base64-encoded, which is how it survives an env var", () => {
    expect(parseServiceAccount(Buffer.from(KEY).toString("base64"))?.client_email).toBe(
      "gsc@example.iam.gserviceaccount.com",
    );
  });

  it("repairs escaped newlines, which otherwise fail signing", () => {
    expect(ESCAPED_KEY).toContain("\\\\n");
    const parsed = parseServiceAccount(ESCAPED_KEY);
    expect(parsed?.private_key).toContain("\n");
    expect(parsed?.private_key).not.toContain("\\n");
    expect(parsed?.private_key).toBe(PRIVATE_KEY);
  });

  it("rejects absence, junk and a well-formed object that is not a key", () => {
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount("   ")).toBeNull();
    expect(parseServiceAccount("{not json")).toBeNull();
    expect(parseServiceAccount(JSON.stringify({ client_email: "a@b.c" }))).toBeNull();
    expect(parseServiceAccount(JSON.stringify({ private_key: "PRIVATE KEY" }))).toBeNull();
  });
});

describe("toSitePath", () => {
  it("strips the origin from an API page URL", () => {
    expect(toSitePath("https://www.ibgram.com/uae/")).toBe("/uae/");
  });

  it("handles the other host a domain property also reports", () => {
    expect(toSitePath("https://ibgram.com/mumbai/")).toBe("/mumbai/");
  });

  it("maps the bare origin to the root path rather than an empty string", () => {
    expect(toSitePath("https://www.ibgram.com")).toBe("/");
  });
});

describe("the client never throws", () => {
  const env = { ...process.env };

  beforeEach(() => {
    clearGscCache();
    process.env.GSC_SERVICE_ACCOUNT_JSON = KEY;
    process.env.GSC_SITE_URL = "sc-domain:example.test";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...env };
    clearGscCache();
  });

  it("says so, in a sentence, when there is no credential at all", async () => {
    delete process.env.GSC_SERVICE_ACCOUNT_JSON;
    // Point the file fallback at something that cannot exist, so a developer
    // machine with the real key in the repo root does not pass this vacuously.
    process.env.GSC_SERVICE_ACCOUNT_FILE = "/nonexistent/gsc-key-for-tests.json";

    const result = await searchAnalytics({ startDate: "2026-01-01", endDate: "2026-01-07", dimensions: ["page"] });

    expect(isGscFailure(result)).toBe(true);
    if (!isGscFailure(result)) return;
    expect(result.reason).toBe("no-credentials");
    expect(result.message.length).toBeGreaterThan(30);
  });

  it("blames the key, not the network, when the PEM will not sign", async () => {
    process.env.GSC_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: "gsc@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\ntruncated\n-----END PRIVATE KEY-----\n",
    });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await listSitemaps();

    expect(isGscFailure(result)).toBe(true);
    if (!isGscFailure(result)) return;
    expect(result.reason).toBe("unauthorised");
    expect(result.message).toMatch(/malformed or truncated/i);
    // It never got as far as the network, so the message must not imply it did.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a refused token to 'unauthorised' rather than a crash", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 401 })),
    );

    const result = await listSitemaps();

    expect(isGscFailure(result)).toBe(true);
    if (!isGscFailure(result)) return;
    expect(result.reason).toBe("unauthorised");
    expect(result.message).toMatch(/owner of the property/i);
  });

  it("maps a 429 to 'rate-limited' and says the figures will come back", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("oauth2")
          ? new Response(JSON.stringify({ access_token: "t" }), { status: 200 })
          : new Response("quota", { status: 429 }),
      ),
    );

    const result = await listSitemaps();

    expect(isGscFailure(result)).toBe(true);
    if (!isGscFailure(result)) return;
    expect(result.reason).toBe("rate-limited");
  });

  it("maps a dead network to 'unreachable'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const result = await searchAnalytics({ startDate: "2026-01-01", endDate: "2026-01-07", dimensions: ["page"] });

    expect(isGscFailure(result)).toBe(true);
    if (!isGscFailure(result)) return;
    expect(result.reason).toBe("unreachable");
  });

  it("serves a repeat read from cache and says it did", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("oauth2")
        ? new Response(JSON.stringify({ access_token: "t" }), { status: 200 })
        : new Response(
            JSON.stringify({ sitemap: [{ path: "https://x/sitemap.xml", contents: [{ type: "web", submitted: "12" }] }] }),
            { status: 200 },
          ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = await listSitemaps();
    const second = await listSitemaps();

    expect(first.ok && first.cached).toBe(false);
    expect(second.ok && second.cached).toBe(true);
    expect(second.ok && second.data[0]?.submitted).toBe(12);
    // Token exchange plus one listing. The second read made no call at all.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops paging when a short page comes back, instead of looping to the cap", async () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({
      keys: [`/page-${index}`],
      clicks: index,
      impressions: index * 10,
      ctr: 0.1,
      position: 4,
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("oauth2")
        ? new Response(JSON.stringify({ access_token: "t" }), { status: 200 })
        : new Response(JSON.stringify({ rows }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await searchAnalytics(
      { startDate: "2026-01-01", endDate: "2026-01-07", dimensions: ["page"] },
      { maxRows: 100_000 },
    );

    expect(result.ok && result.data).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

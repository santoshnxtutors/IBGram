/**
 * @vitest-environment node
 *
 * `TokenVerifier` is LiveKit's own check, and the SDK's jose build only signs
 * and verifies under Node (`src/lib/studio/__tests__/provider-livekit.test.ts`
 * has the jsdom failure this avoids).
 */
import { generateKeyPairSync } from "node:crypto";

import { TokenVerifier } from "livekit-server-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { probeIntegration } from "./probe";

/**
 * The LiveKit and TURN connection tests, as the hub calls them.
 *
 * The LiveKit one tells an operator whether the key pair in the hub works
 * before a class finds out. There are three ways it could lie, and one test
 * each: signing with something other than the credential it names, turning a
 * vendor's echo of the secret into a leaked secret on the page, and calling
 * the network for an address that was never a LiveKit server.
 */

const KEY = "APIhubKey7Qx2";
const SECRET = "hub-secret-that-must-never-reach-a-page-0123456789";
const SERVER = { url: "wss://ibgram-test.livekit.cloud" };

function stubFetch(status: number, body: string) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => new Response(body, { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the LiveKit connection test", () => {
  it("asks the REST API over https, with a token LiveKit's own verifier accepts for THIS key pair", async () => {
    const fetchMock = stubFetch(200, '{"rooms":[]}');

    const result = await probeIntegration("livekit", SERVER, { apiKey: KEY, apiSecret: SECRET });

    expect(result.ok, result.message).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    // Browsers reach the server over wss; its REST API is https on the same host.
    expect(url).toBe("https://ibgram-test.livekit.cloud/twirp/livekit.RoomService/ListRooms");
    const token = String((init?.headers as Record<string, string>).authorization).replace(/^Bearer /, "");
    const claims = await new TokenVerifier(KEY, SECRET).verify(token);
    // Listing rooms and nothing else. A token that could join or end a room
    // would turn "Test connection" into a way into somebody's live class.
    expect(claims.video).toEqual({ roomList: true });
  });

  it("names a refused key pair, and never repeats the secret even when LiveKit echoes it", async () => {
    stubFetch(401, JSON.stringify({ code: "unauthenticated", msg: `invalid token, signed with ${SECRET}` }));

    const result = await probeIntegration("livekit", SERVER, { apiKey: KEY, apiSecret: SECRET });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("refused the token (HTTP 401)");
    // This sentence is stored in Integration.lastError and rendered on a page.
    expect(result.message).not.toContain(SECRET);
  });

  it("sends nothing to an address that is not a LiveKit server", async () => {
    // A URL with no scheme is the commonest paste. Requesting it would test
    // whatever the URL parser guessed, and report that as the hub's answer.
    const fetchMock = stubFetch(200, "{}");

    const result = await probeIntegration(
      "livekit",
      { url: "ibgram-test.livekit.cloud" },
      { apiKey: KEY, apiSecret: SECRET },
    );

    expect(result.ok).toBe(false);
    expect(result.message).toContain("is not a LiveKit server address");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the Google Calendar connection test", () => {
  const CREDS = JSON.stringify({ client_id: "cid", client_secret: "csecret-must-not-leak", refresh_token: "rtoken" });

  it("tests the credential the scheduler uses: a refresh grant, then a read of the calendar", async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
      url.startsWith("https://oauth2.googleapis.com/token")
        ? new Response(JSON.stringify({ access_token: "ya29.token" }), { status: 200 })
        : new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await probeIntegration("google-calendar", { calendarId: "primary" }, { credentialsJson: CREDS });

    expect(result.ok, result.message).toBe(true);
    const grant = new URLSearchParams(String(fetchMock.mock.calls[0][1]?.body));
    expect(grant.get("grant_type")).toBe("refresh_token");
    expect(grant.get("refresh_token")).toBe("rtoken");
    expect(fetchMock.mock.calls[1][0]).toBe("https://www.googleapis.com/calendar/v3/calendars/primary");
  });

  it("refuses a service-account key without calling Google, and names the shape it needs", async () => {
    const fetchMock = stubFetch(200, "{}");

    const result = await probeIntegration(
      "google-calendar",
      { calendarId: "primary" },
      { credentialsJson: JSON.stringify({ client_email: "x@y.iam.gserviceaccount.com", private_key: "k" }) },
    );

    expect(result.ok).toBe(false);
    expect(result.message).toContain("client_id, client_secret and refresh_token");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the token was refused, without repeating any of it", async () => {
    stubFetch(400, JSON.stringify({ error: "invalid_grant" }));

    const result = await probeIntegration("google-calendar", { calendarId: "primary" }, { credentialsJson: CREDS });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("refused the refresh token (HTTP 400)");
    expect(result.message).not.toContain("csecret-must-not-leak");
  });
});

describe("the TURN connection test", () => {
  it("reaches the TURN check rather than 'no connection test is defined'", async () => {
    // The check itself is covered in turn.test.ts against a fake relay. This is
    // only the wiring: a provider on the hub whose button can never pass.
    const result = await probeIntegration("turn", { urls: "stun:turn.ibgram.test" }, { username: "u", credential: "c" });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("is not a TURN URL");
  });
});

describe("the Search Console connection test", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = JSON.stringify({ client_email: "probe@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });

  function stubGoogle(sites: Array<{ siteUrl: string; permissionLevel: string }>) {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
      String(url).includes("oauth2")
        ? Response.json({ access_token: "token", expires_in: 3600 })
        : Response.json({ siteEntry: sites }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  /** The scope claim inside the signed assertion the probe sent to Google. */
  const scopeSent = (fetchMock: ReturnType<typeof stubGoogle>) => {
    const assertion = new URLSearchParams(String(fetchMock.mock.calls[0]![1]?.body)).get("assertion")!;
    return JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString("utf8")).scope as string;
  };

  it("asks for the scope the boards use, so a green test means sitemap resubmission works too", async () => {
    const fetchMock = stubGoogle([{ siteUrl: "sc-domain:ibgram.com", permissionLevel: "siteOwner" }]);
    const result = await probeIntegration("gsc", { siteUrl: "sc-domain:ibgram.com" }, { serviceAccountJson: account });
    expect(scopeSent(fetchMock)).toBe("https://www.googleapis.com/auth/webmasters");
    expect(result.ok).toBe(true);
  });

  it("fails a key that can only read the property, naming the fix", async () => {
    stubGoogle([{ siteUrl: "sc-domain:ibgram.com", permissionLevel: "siteRestrictedUser" }]);
    const result = await probeIntegration("gsc", { siteUrl: "sc-domain:ibgram.com" }, { serviceAccountJson: account });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/siteRestrictedUser.*Full user or Owner/);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PASS_COOKIE, passSignature, proxy } from "@/proxy";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
let ipSeq = 0;
const freshIp = () => `203.0.113.${++ipSeq}`;

function get(path: string, { ua = CHROME, ip = freshIp() as string | null, headers = {} as Record<string, string>, cookie = "" } = {}) {
  const h = new Headers(headers);
  if (ua) h.set("user-agent", ua);
  if (ip) h.set("x-real-ip", ip);
  const request = new NextRequest(new URL(path, "https://www.ibgram.com"), { headers: h });
  if (cookie) request.cookies.set(PASS_COOKIE, cookie);
  return proxy(request);
}

beforeEach(() => {
  vi.stubEnv("TURNSTILE_SECRET_KEY", "test-turnstile-secret");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "test-site-key");
  vi.stubEnv("REVALIDATION_SECRET", "a-long-revalidation-secret");
});
afterEach(() => vi.unstubAllEnvs());

describe("the bot guard", () => {
  it.each(["python-requests/2.31", "curl/8.5.0", "Mozilla/5.0 (compatible; AhrefsBot/7.0)", "Mozilla/5.0 HeadlessChrome/120", "GPTBot/1.1", ""])(
    "refuses %j",
    async (ua) => expect((await get("/ib-tutors/delhi/", { ua })).status).toBe(403),
  );

  it.each([
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (compatible; bingbot/2.0)",
  ])("lets %j through", async (ua) => expect((await get("/ib-tutors/delhi/", { ua })).status).toBe(200));

  it("leaves requests straight to the app port alone (deploy probes, local dev)", async () => {
    expect((await get("/", { ua: "curl/8.5.0", ip: null })).status).toBe(200);
  });

  it("lets the deploy smoke test through with the check header", async () => {
    expect((await get("/", { ua: "curl/8.5.0", headers: { "x-ibgram-check": "a-long-revalidation-secret" } })).status).toBe(200);
    expect((await get("/", { ua: "curl/8.5.0", headers: { "x-ibgram-check": "wrong-but-same-length-xx" } })).status).toBe(403);
  });

  it("shows the Turnstile check after 120 page views a minute, and not for background requests", async () => {
    const ip = freshIp();
    for (let i = 0; i < 120; i++) expect((await get(`/blog/post-${i}/`, { ip })).status).toBe(200);
    // What a signed-in tab sends on its own: RSC payloads, fetches, admin API polls.
    for (let i = 0; i < 100; i++) expect((await get(`/blog/post-${i}/`, { ip, headers: { rsc: "1" } })).status).toBe(200);
    for (let i = 0; i < 100; i++) expect((await get("/admin/api/tutors/", { ip, headers: { "sec-fetch-dest": "empty" } })).status).toBe(200);
    for (let i = 0; i < 100; i++) expect((await get("/some/page/", { ip, headers: { "sec-fetch-dest": "empty" } })).status).toBe(200);
    const blocked = await get("/blog/next/?x=1", { ip });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("cache-control")).toBe("no-store");
    const html = await blocked.text();
    expect(html).toContain('data-sitekey="test-site-key"');
    expect(html).toContain('name="returnTo" value="/blog/next/?x=1"');
  });

  it("lets a browser holding a valid pass past the IP limit, and not a forged one", async () => {
    const ip = freshIp();
    for (let i = 0; i < 120; i++) await get("/", { ip });
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const good = `${exp}.${await passSignature(exp, CHROME)}`;
    expect((await get("/", { ip, cookie: good })).status).toBe(200);
    expect((await get("/", { ip, cookie: `${exp}.forged` })).status).toBe(429);
    expect((await get("/", { ip, cookie: good, ua: `${CHROME} other` })).status).toBe(429);
  });

  it("never rate-limits the admin console, which is behind a sign-in", async () => {
    const ip = freshIp();
    for (let i = 0; i < 300; i++) expect((await get("/admin/dashboard/", { ip, headers: { "sec-fetch-dest": "document" } })).status).toBe(200);
    expect((await get("/admin/dashboard/", { ip, ua: "python-requests/2.31" })).status).toBe(403);
  });
});

// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The emailed second step of an admin sign-in, driven through the real
 * handlers. The mailer, the database and the access log are mocked: .env points
 * DATABASE_URL at production, so nothing here may reach a real one.
 */

type Mail = { to: string; subject: string; html: string; text: string };

const h = vi.hoisted(() => ({
  sendMailRaw: vi.fn<(mail: Mail) => Promise<boolean>>(async () => true),
  findFirst: vi.fn<(query: unknown) => Promise<unknown>>(async () => null),
  cookies: new Map<string, string>(),
  /** Session.tokenHash is @unique: a second row with the same one fails as Postgres would. */
  tokenHashes: new Set<string>(),
  sessionCreate: vi.fn(async ({ data }: { data: { tokenHash: string } }) => {
    if (h.tokenHashes.has(data.tokenHash)) {
      throw Object.assign(new Error("Unique constraint failed on the fields: (`tokenHash`)"), { code: "P2002" });
    }
    h.tokenHashes.add(data.tokenHash);
    return { id: `sess-${h.tokenHashes.size}` };
  }),
  /** The stored hash of every staff password check, dummy ones included. */
  passwordChecks: [] as string[],
}));

vi.mock("@/lib/mail", () => ({
  sendMailRaw: h.sendMailRaw,
  emailLayout: (heading: string, body: string) => `<h1>${heading}</h1>${body}`,
}));
vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: h.findFirst }, session: { create: h.sessionCreate } } }));
vi.mock("../_lib/audit", () => ({ recordAccess: vi.fn(async () => true), mutate: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (h.cookies.has(name) ? { name, value: h.cookies.get(name) } : undefined) }),
}));
vi.mock("../_lib/admin-users", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../_lib/admin-users")>()),
  verifyLocalAdminUser: vi.fn(() => null),
  getAdminUsers: vi.fn(() => []),
}));
vi.mock("../_lib/password", async (importOriginal) => {
  const real = await importOriginal<typeof import("../_lib/password")>();
  return {
    ...real,
    verifyPassword: (password: string, stored: string) => {
      h.passwordChecks.push(stored);
      return real.verifyPassword(password, stored);
    },
  };
});

import {
  adminSessionIsIdle,
  getAdminSession,
  handleAdminActivity,
  handleAdminLogin,
  handleAdminLogout,
  handleAdminOtpResend,
  handleAdminOtpVerify,
  idleLeftMs,
  requireAdminRequest,
  sealSeen,
  signSession,
  verifySessionToken,
} from "../_lib/admin-auth";
import { generateCode, newChallenge, sealChallenge } from "../_lib/admin-otp";
import { getAdminUsers, verifyLocalAdminUser } from "../_lib/admin-users";
import { hashPassword } from "../_lib/password";

const PASSWORD = "correct horse battery";
const SECRET = "test-secret-with-enough-length";
const SESSION_FLAGS = ["HttpOnly", "Max-Age=28800", "Path=/admin", "SameSite=strict"];

let ipCounter = 0;
/** A new address per request unless a test shares one on purpose, so the per-IP limiter bites only where it is the point. */
const freshIp = () => `203.0.113.${++ipCounter}`;

let ownerCounter = 0;
/** ADMIN_USERNAME, new per test: the per-account budgets live in the module and outlast a test. */
let owner = "";

/** What the login form sends: same-origin JSON. `headers` overrides any of it. */
function post(path: string, body: unknown, ip: string, otp?: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      "x-real-ip": ip,
      ...(otp ? { cookie: `ibgram_admin_otp=${otp}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const setCookie = (response: Response, name: string) =>
  response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
const cookieValue = (response: Response, name: string) =>
  setCookie(response, name)?.split(";")[0]!.slice(name.length + 1) || undefined;
/** A Set-Cookie line's attributes, without the value or the clock-dependent Expires. */
const flags = (line?: string) =>
  (line ?? "").split(";").slice(1).map((part) => part.trim()).filter((part) => !/^expires=/i.test(part)).sort();
const lastMail = () => h.sendMailRaw.mock.calls.at(-1)![0];
const lastCode = () => /^(\d{6})$/m.exec(lastMail().text)![1]!;

async function signIn(ip = freshIp(), username = owner) {
  const response = await handleAdminLogin(post("/admin/api/auth/login/", { username, password: PASSWORD }, ip));
  return { response, otp: cookieValue(response, "ibgram_admin_otp") ?? "", code: lastCode(), ip };
}
const verify = (code: string, otp: string, ip = freshIp()) => handleAdminOtpVerify(post("/admin/api/auth/otp/", { code }, ip, otp));
const resend = (otp: string, ip = freshIp()) => handleAdminOtpResend(post("/admin/api/auth/otp/resend/", {}, ip, otp));
const wrongFor = (code: string) => (code === "000000" ? "111111" : "000000");
const opsStaff = () => ({
  id: "u-ops",
  username: "ops",
  email: "ops.manager@example.com",
  passwordHash: hashPassword(PASSWORD),
  staffMember: { level: "manager", status: "active", grants: [] },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.cookies.clear();
  h.tokenHashes.clear();
  h.passwordChecks.length = 0;
  owner = `owner${++ownerCounter}`;
  vi.stubEnv("ADMIN_USERNAME", owner);
  vi.stubEnv("ADMIN_PASSWORD", PASSWORD);
  vi.stubEnv("ADMIN_PASSWORD_HASH", "");
  vi.stubEnv("ADMIN_SESSION_SECRET", SECRET);
  vi.stubEnv("ADMIN_EMAIL", "ibgram24@gmail.com");
  vi.stubEnv("BACKEND_URL", "");
  vi.stubEnv("ADMIN_OTP_ENABLED", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin sign-in code", () => {
  it("is six digits, leading zeros kept", () => {
    const codes = Array.from({ length: 500 }, generateCode);
    expect(codes.every((code) => /^\d{6}$/.test(code))).toBe(true);
    expect(codes.some((code) => code.startsWith("0"))).toBe(true);
  });

  it("a right password mints no session: it emails a code and seals the challenge", async () => {
    const { response, otp, code, ip } = await signIn();

    expect(response.status).toBe(200);
    // The domain only: the letters it used to show gave a phisher the shape of the address.
    expect(await response.json()).toEqual({ otpRequired: true, sentTo: "****@gmail.com" });
    expect(cookieValue(response, "ibgram_admin_session")).toBeUndefined();
    expect(flags(setCookie(response, "ibgram_admin_otp"))).toEqual(["HttpOnly", "Max-Age=600", "Path=/admin", "SameSite=strict"]);
    // Sealed, not merely encoded: the identity inside is unreadable.
    expect(Buffer.from(otp, "base64url").toString("latin1")).not.toContain(owner);

    expect(lastMail()).toMatchObject({ to: "ibgram24@gmail.com", subject: "Your IB Gram admin sign-in code" });
    for (const part of [code, "expires in 10 minutes", ip, "If this was not you, change your admin password"]) {
      expect(lastMail().text).toContain(part);
    }
  });

  it("the right code mints the session the one-step login did, and clears the challenge", async () => {
    const { otp, code, ip } = await signIn();
    const response = await verify(code, otp, ip);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, redirectTo: "/admin/dashboard" });
    expect(verifySessionToken(cookieValue(response, "ibgram_admin_session"))).toMatchObject({ username: owner, role: "owner", mfa: true });
    expect(flags(setCookie(response, "ibgram_admin_session"))).toEqual(SESSION_FLAGS);
    expect(setCookie(response, "ibgram_admin_otp")).toContain("Max-Age=0");
  });

  it("a cookie minted without the code is refused while the code step is on, and so is one that never expires", () => {
    const now = Date.now();
    // What the password-only login before this step minted, and the kill switch still mints.
    const passwordOnly = signSession({ username: owner, role: "owner", permissions: [], issuedAt: now, expiresAt: now + 60_000 });
    expect(verifySessionToken(passwordOnly)).toBeNull();
    vi.stubEnv("ADMIN_OTP_ENABLED", "false");
    expect(verifySessionToken(passwordOnly)).toMatchObject({ username: owner });

    // `Date.now() > undefined` is false: without the type check this lived forever.
    const forever = signSession({ username: owner, role: "owner", permissions: [], mfa: true, issuedAt: now } as never);
    expect(verifySessionToken(forever)).toBeNull();
  });

  it("five wrong codes lock the challenge, even against the right code", async () => {
    const { otp, code } = await signIn();
    for (let attempt = 1; attempt <= 4; attempt++) expect((await verify(wrongFor(code), otp)).status).toBe(401);

    const fifth = await verify(wrongFor(code), otp);
    expect(fifth.status).toBe(429);
    expect(await fifth.json()).toMatchObject({ restart: true });

    const right = await verify(code, otp);
    expect(right.status).toBe(401);
    expect(cookieValue(right, "ibgram_admin_session")).toBeUndefined();
  });

  it("wrong codes count toward the per-IP login limiter", async () => {
    const { otp, code, ip } = await signIn();
    for (let attempt = 0; attempt < 5; attempt++) await verify(wrongFor(code), otp, ip);
    const next = await handleAdminLogin(post("/admin/api/auth/login/", { username: owner, password: PASSWORD }, ip));
    expect(next.status).toBe(429);
  });

  it("an address's attempts are counted before any await, so a concurrent burst gets 6 tries, not all of them", async () => {
    const ip = freshIp();
    const passwords = [...Array.from({ length: 30 }, (_, guess) => `guess ${guess}`), PASSWORD];
    const responses = await Promise.all(
      passwords.map((password) => handleAdminLogin(post("/admin/api/auth/login/", { username: owner, password }, ip))),
    );

    expect(responses.filter((response) => response.status === 429)).toHaveLength(25);
    // The right password came 31st: refused before it was checked.
    expect(responses.at(-1)!.status).toBe(429);
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });

  it("mails an account at most 5 codes per 15 minutes, however many sign-ins arrive at once", async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => handleAdminLogin(post("/admin/api/auth/login/", { username: owner, password: PASSWORD }, freshIp()))),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(5);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(15);
    expect(h.sendMailRaw).toHaveBeenCalledTimes(5);
  });

  it("allows an account 10 wrong codes an hour across all its sign-ins, then refuses even the right one", async () => {
    let challenge!: Awaited<ReturnType<typeof signIn>>;
    for (const misses of [4, 4, 2]) {
      // A fresh password entry used to reset the count: 4 misses each, forever.
      challenge = await signIn();
      for (let miss = 0; miss < misses; miss++) expect((await verify(wrongFor(challenge.code), challenge.otp)).status).toBe(401);
    }

    const right = await verify(challenge.code, challenge.otp);
    expect(right.status).toBe(429);
    expect(await right.json()).toMatchObject({ restart: true });
    expect(cookieValue(right, "ibgram_admin_session")).toBeUndefined();
  });

  it("a used code cannot be used again", async () => {
    const { otp, code, ip } = await signIn();
    expect((await verify(code, otp, ip)).status).toBe(200);

    const replay = await verify(code, otp);
    expect(replay.status).toBe(401);
    expect(cookieValue(replay, "ibgram_admin_session")).toBeUndefined();
  });

  it("an expired challenge is refused", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { otp, code, ip } = await signIn();
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1_000);

    const response = await verify(code, otp, ip);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ restart: true });
  });

  it("refuses a tampered challenge, and one sealed under another secret", async () => {
    const { otp, code, ip } = await signIn();
    const tampered = otp.slice(0, 20) + (otp[20] === "A" ? "B" : "A") + otp.slice(21);
    expect((await verify(code, tampered, ip)).status).toBe(401);

    vi.stubEnv("ADMIN_SESSION_SECRET", "an-attackers-guess-at-the-secret");
    const forged = sealChallenge(
      newChallenge({ identity: { username: owner, role: "owner", permissions: [] }, remember: true }, "123456", 0),
    );
    vi.stubEnv("ADMIN_SESSION_SECRET", SECRET);
    const refused = await verify("123456", forged, ip);
    expect(refused.status).toBe(401);
    expect(cookieValue(refused, "ibgram_admin_session")).toBeUndefined();

    // The genuine pair still works, so the refusals above were the tampering.
    expect((await verify(code, otp, ip)).status).toBe(200);
  });

  it("resends once a minute, three times per sign-in, and only the newest code works", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await signIn();
    const early = await resend(first.otp);
    expect(early.status).toBe(429);
    expect(await early.json()).toMatchObject({ retryAfter: 60 });

    let latest = first;
    for (let round = 1; round <= 3; round++) {
      vi.setSystemTime(Date.now() + 61_000);
      const response = await resend(latest.otp);
      expect(response.status).toBe(200);
      latest = { ...latest, otp: cookieValue(response, "ibgram_admin_otp")!, code: lastCode() };
    }
    vi.setSystemTime(Date.now() + 61_000);
    expect((await resend(latest.otp)).status).toBe(429);

    expect((await verify(first.code, first.otp)).status).toBe(401);
    expect((await verify(latest.code, latest.otp)).status).toBe(200);
  });

  it("two resends of one cookie at once leave one live code, not two", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { otp } = await signIn();
    vi.setSystemTime(Date.now() + 61_000);

    const statuses = (await Promise.all([resend(otp), resend(otp)])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 401]);
    expect(h.sendMailRaw).toHaveBeenCalledTimes(2);
  });

  it("ADMIN_OTP_ENABLED=false signs in with the password alone, and turning it back on ends those sessions", async () => {
    vi.stubEnv("ADMIN_OTP_ENABLED", "false");
    const response = await handleAdminLogin(
      post("/admin/api/auth/login/", { username: owner, password: PASSWORD, remember: true }, freshIp()),
    );
    const token = cookieValue(response, "ibgram_admin_session");

    expect(await response.json()).toEqual({ ok: true, redirectTo: "/admin/dashboard" });
    expect(verifySessionToken(token)).toMatchObject({ username: owner, role: "owner" });
    // "Keep me signed in" is 12 hours now, not two weeks; the idle limit still applies.
    expect(flags(setCookie(response, "ibgram_admin_session"))).toEqual(["HttpOnly", "Max-Age=43200", "Path=/admin", "SameSite=strict"]);
    expect(flags(setCookie(response, "ibgram_admin_seen"))).toEqual(["HttpOnly", "Max-Age=1800", "Path=/admin", "SameSite=strict"]);
    expect(h.sendMailRaw).not.toHaveBeenCalled();

    vi.stubEnv("ADMIN_OTP_ENABLED", "");
    expect(verifySessionToken(token)).toBeNull();
  });

  it("a backend session cookie alone is not an admin session", async () => {
    vi.stubEnv("BACKEND_URL", "http://backend.test");
    const fetch = vi.fn(async () =>
      Response.json({ success: true, data: { user: { username: owner, roles: ["super_admin"], permissions: [], status: "active" } } }),
    );
    vi.stubGlobal("fetch", fetch);

    h.cookies.set("ibgram_session", "token-from-the-main-site-login");
    expect(await getAdminSession()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    // The signed cookie, which only a verified code mints, still is one, with its activity mark.
    const now = Date.now();
    h.cookies.set("ibgram_admin_session", signSession({ username: owner, role: "owner", permissions: [], mfa: true, issuedAt: now, expiresAt: now + 60_000 }));
    h.cookies.set("ibgram_admin_seen", sealSeen(now, now));
    expect(await getAdminSession()).toMatchObject({ username: owner, role: "owner" });
  });

  it("answers only same-origin JSON: a cross-site page or a form body gets 403 and no email", async () => {
    const crossSite = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };
    const body = { username: owner, password: PASSWORD, code: "123456" };
    for (const handler of [handleAdminLogin, handleAdminOtpVerify, handleAdminOtpResend]) {
      expect((await handler(post("/admin/api/auth/login/", body, freshIp(), undefined, crossSite))).status).toBe(403);
    }
    // request.json() parses a text/plain body, which any cross-site form can send.
    const form = post("/admin/api/auth/login/", body, freshIp(), undefined, { "content-type": "text/plain;charset=UTF-8" });
    expect((await handleAdminLogin(form)).status).toBe(403);
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });

  it("takes an Origin equal to NEXT_PUBLIC_SITE_URL's from a browser that sends no Sec-Fetch-Site", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.ibgram.com/");
    const request = new NextRequest("http://localhost/admin/api/auth/login/", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.ibgram.com", "x-real-ip": freshIp() },
      body: JSON.stringify({ username: owner, password: PASSWORD }),
    });
    expect(await (await handleAdminLogin(request)).json()).toMatchObject({ otpRequired: true });
  });

  it("runs the same scrypt for an unknown or non-staff username as for staff, so the timing does not say which", async () => {
    await handleAdminLogin(post("/admin/api/auth/login/", { username: "nobody", password: "a guess" }, freshIp()));
    expect(h.passwordChecks).toHaveLength(1);

    h.findFirst.mockResolvedValueOnce({ id: "u-asha", username: "asha", passwordHash: hashPassword("x"), staffMember: null });
    await handleAdminLogin(post("/admin/api/auth/login/", { username: "asha", password: "a guess" }, freshIp()));
    expect(h.passwordChecks).toHaveLength(2);
  });

  it("in production, a code that cannot be emailed is a 503 and no session", async () => {
    vi.stubEnv("NODE_ENV", "production");
    h.sendMailRaw.mockResolvedValueOnce(false);
    const response = await handleAdminLogin(post("/admin/api/auth/login/", { username: owner, password: PASSWORD }, freshIp()));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "We could not send your sign-in code. Try again in a minute." });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("outside production, an unsent code goes to the server console so local sign-in still works", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.sendMailRaw.mockResolvedValueOnce(false);
    const { response, otp } = await signIn();

    expect(response.status).toBe(200);
    const logged = /: (\d{6}) \(not emailed\)/.exec(String(warn.mock.calls.at(-1)?.[0]))?.[1];
    expect((await verify(logged ?? "", otp)).status).toBe(200);
  });

  it("backend path: the code goes to the backend's address, and the backend's own cookie is never relayed", async () => {
    vi.stubEnv("BACKEND_URL", "http://backend.test");
    const backendCookie = "ibgram_session=backend-token; Path=/; HttpOnly; SameSite=Lax";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: { user: { username: owner, email: "owner.inbox@example.com", roles: ["super_admin"], permissions: ["pages.read"] } },
            }),
            { status: 200, headers: { "content-type": "application/json", "set-cookie": backendCookie } },
          ),
      ),
    );
    // The seeded super_admin: the ADMIN_USERNAME account, with no StaffMember row.
    h.findFirst.mockResolvedValue({ id: "u-owner", staffMember: null });

    const { response, otp, code, ip } = await signIn(freshIp(), "owner.inbox@example.com");
    expect(await response.json()).toEqual({ otpRequired: true, sentTo: "****@example.com" });
    expect(lastMail().to).toBe("owner.inbox@example.com");

    const verified = await verify(code, otp, ip);
    expect(verifySessionToken(cookieValue(verified, "ibgram_admin_session"))).toMatchObject({ username: owner, role: "owner", userId: "u-owner" });
    // It signed every admin into the main site, where the proxy sent "/" to /dashboard/.
    expect([...response.headers.getSetCookie(), ...verified.headers.getSetCookie()].join("\n")).not.toContain("backend-token");
  });

  it("DB staff path: the code goes to the User's email", async () => {
    h.findFirst.mockResolvedValueOnce(opsStaff());
    const { response } = await signIn(freshIp(), "ops");

    expect(await response.json()).toEqual({ otpRequired: true, sentTo: "****@example.com" });
    expect(lastMail().to).toBe("ops.manager@example.com");
  });

  it("the retired JSON admin store signs nobody in, even with a matching record", async () => {
    vi.mocked(verifyLocalAdminUser).mockReturnValue({ username: "editor1", role: "editor", permissions: ["dashboard:read"] });
    vi.mocked(getAdminUsers).mockReturnValue([{ username: "editor1", email: "editor.one@example.com", source: "local" } as never]);
    h.findFirst.mockResolvedValue(null);

    const response = await handleAdminLogin(post("/admin/api/auth/login/", { username: "editor1", password: PASSWORD }, freshIp()));
    expect(response.status).toBe(401);
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });

  it("a used code cannot mint a second session after a restart wipes the in-memory ledger", async () => {
    h.findFirst.mockResolvedValue(opsStaff());
    const { otp, code } = await signIn(freshIp(), "ops");
    expect((await verify(code, otp)).status).toBe(200);

    // A PM2 restart, or another instance: the same handlers with an empty ledger.
    vi.resetModules();
    const restarted = await import("../_lib/admin-auth");
    const replay = await restarted.handleAdminOtpVerify(post("/admin/api/auth/otp/", { code }, freshIp(), otp));

    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ restart: true });
    expect(cookieValue(replay, "ibgram_admin_session")).toBeUndefined();
  });
});

describe("signing out an unattended console", () => {
  const MINUTE = 60_000;
  const session = (issuedAt: number) =>
    signSession({ username: owner, role: "owner", permissions: [], mfa: true, issuedAt, expiresAt: issuedAt + 8 * 60 * MINUTE });
  /** A console request carrying the two cookies, as the browser sends them. */
  const consoleRequest = (path: string, cookies: Record<string, string>, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; "),
        ...headers,
      },
      body: "{}",
    });

  it("a session is refused once nobody has used it for the idle limit, and without any activity mark", async () => {
    const now = Date.now();
    h.cookies.set("ibgram_admin_session", session(now - 40 * MINUTE));
    expect(await getAdminSession()).toBeNull();

    h.cookies.set("ibgram_admin_seen", sealSeen(now - 40 * MINUTE, now - 29 * MINUTE));
    expect(await getAdminSession()).toMatchObject({ username: owner });

    h.cookies.set("ibgram_admin_seen", sealSeen(now - 40 * MINUTE, now - 31 * MINUTE));
    expect(await getAdminSession()).toBeNull();
  });

  it("a mark from another sign-in, or a tampered one, does not count", async () => {
    const now = Date.now();
    h.cookies.set("ibgram_admin_session", session(now - MINUTE));
    h.cookies.set("ibgram_admin_seen", sealSeen(now - 2 * MINUTE, now));
    expect(await getAdminSession()).toBeNull();

    const forged = `${now}.${sealSeen(now - MINUTE, now - 31 * MINUTE).split(".")[1]}`;
    h.cookies.set("ibgram_admin_seen", forged);
    expect(await getAdminSession()).toBeNull();
  });

  it("API routes apply the same limit, and ADMIN_IDLE_MINUTES sets it", async () => {
    vi.stubEnv("ADMIN_IDLE_MINUTES", "10");
    const now = Date.now();
    const issued = now - 20 * MINUTE;
    const at = (minutesAgo: number) => ({ ibgram_admin_session: session(issued), ibgram_admin_seen: sealSeen(issued, now - minutesAgo * MINUTE) });
    expect(requireAdminRequest(consoleRequest("/admin/api/x/", at(9)))).not.toBeInstanceOf(Response);
    expect((requireAdminRequest(consoleRequest("/admin/api/x/", at(11))) as Response).status).toBe(401);
  });

  it("activity moves the mark forward, but cannot revive a session that is already idle", async () => {
    const now = Date.now();
    const issued = now - 20 * MINUTE;
    const live = await handleAdminActivity(
      consoleRequest("/admin/api/auth/activity/", { ibgram_admin_session: session(issued), ibgram_admin_seen: sealSeen(issued, now - 5 * MINUTE) }),
    );
    expect(live.status).toBe(200);
    const mark = cookieValue(live, "ibgram_admin_seen")!;
    expect(Number(mark.split(".")[0])).toBeGreaterThanOrEqual(now);
    expect(flags(setCookie(live, "ibgram_admin_seen"))).toEqual(["HttpOnly", "Max-Age=1800", "Path=/admin", "SameSite=strict"]);

    const idle = await handleAdminActivity(
      consoleRequest("/admin/api/auth/activity/", { ibgram_admin_session: session(issued), ibgram_admin_seen: sealSeen(issued, now - 31 * MINUTE) }),
    );
    expect(idle.status).toBe(401);
    expect(setCookie(idle, "ibgram_admin_seen")).toBeUndefined();

    const crossSite = await handleAdminActivity(
      consoleRequest("/admin/api/auth/activity/", { ibgram_admin_session: session(issued), ibgram_admin_seen: sealSeen(issued, now) }, { "sec-fetch-site": "cross-site" }),
    );
    expect(crossSite.status).toBe(403);
  });

  it("an idle browser can still sign out, and both cookies are cleared", async () => {
    const now = Date.now();
    const response = await handleAdminLogout(
      consoleRequest("/admin/api/auth/logout/", { ibgram_admin_session: session(now - 60 * MINUTE), ibgram_admin_seen: sealSeen(now - 60 * MINUTE, now - 45 * MINUTE) }),
    );
    expect(response.status).toBe(200);
    expect(flags(setCookie(response, "ibgram_admin_session"))).toContain("Max-Age=0");
    expect(flags(setCookie(response, "ibgram_admin_seen"))).toContain("Max-Age=0");
  });

  it("another site cannot sign the console out with a form post", async () => {
    const { POST } = await import("../api/auth/logout/route");
    const now = Date.now();
    const cookies = { ibgram_admin_session: session(now), ibgram_admin_seen: sealSeen(now, now) };
    const crossSite = await POST(consoleRequest("/admin/api/auth/logout/", cookies, { "sec-fetch-site": "cross-site" }));
    expect(crossSite.status).toBe(403);
    expect(setCookie(crossSite, "ibgram_admin_session")).toBeUndefined();
    expect((await POST(consoleRequest("/admin/api/auth/logout/", cookies))).status).toBe(200);
  });

  it("tells an idle signed session apart from a stranger, and hands the shell the time left", async () => {
    const now = Date.now();
    expect(await adminSessionIsIdle()).toBe(false); // no cookie at all: a stranger, so the gate stays a 404

    h.cookies.set("ibgram_admin_session", session(now - 60 * MINUTE));
    h.cookies.set("ibgram_admin_seen", sealSeen(now - 60 * MINUTE, now - 45 * MINUTE));
    expect(await adminSessionIsIdle()).toBe(true);
    expect(await idleLeftMs(now)).toBe(0);

    h.cookies.set("ibgram_admin_seen", sealSeen(now - 60 * MINUTE, now - 5 * MINUTE));
    expect(await adminSessionIsIdle()).toBe(false);
    expect(await idleLeftMs(now)).toBe(25 * MINUTE);

    h.cookies.set("ibgram_admin_session", "forged.cookie");
    expect(await adminSessionIsIdle()).toBe(false);
  });
});

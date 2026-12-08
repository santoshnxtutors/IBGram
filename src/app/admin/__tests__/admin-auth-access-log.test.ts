// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * What the sign-in handlers leave in the access log, and the env owner's
 * revocable session (audit items 5, 4 and 139).
 *
 * The code step is switched off here so a password alone mints the session:
 * the subject is the log and the Session row, not the emailed code, which
 * admin-auth-otp.test.ts covers.
 */

const h = vi.hoisted(() => ({
  recordAccess: vi.fn(async () => true),
  findFirst: vi.fn<(query: unknown) => Promise<unknown>>(async () => null),
  sessionCreate: vi.fn(async () => ({ id: "sess-1" })),
  sessionRevoke: vi.fn(async () => ({ count: 1 })),
}));

vi.mock("@/lib/db", () => ({
  prisma: { user: { findFirst: h.findFirst }, session: { create: h.sessionCreate, updateMany: h.sessionRevoke } },
}));
vi.mock("../_lib/audit", () => ({ recordAccess: h.recordAccess, mutate: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { handleAdminLogin, handleAdminLogout, signSession, verifySessionToken } from "../_lib/admin-auth";

const PASSWORD = "correct horse battery";

let ipCounter = 0;
function post(path: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      "x-real-ip": `198.51.100.${++ipCounter}`,
      "user-agent": "vitest",
      ...(cookie ? { cookie: `ibgram_admin_session=${cookie}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const sessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith("ibgram_admin_session="))
    ?.split(";")[0]!
    .slice("ibgram_admin_session=".length);

beforeEach(() => {
  vi.clearAllMocks();
  h.findFirst.mockResolvedValue(null);
  vi.stubEnv("ADMIN_USERNAME", "owner");
  vi.stubEnv("ADMIN_PASSWORD", PASSWORD);
  vi.stubEnv("ADMIN_PASSWORD_HASH", "");
  vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
  vi.stubEnv("BACKEND_URL", "");
  vi.stubEnv("ADMIN_OTP_ENABLED", "false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the access log", () => {
  it("records a wrong password as a failed sign-in, naming the account tried", async () => {
    const response = await handleAdminLogin(post("/admin/api/auth/login/", { username: "owner", password: "wrong one" }));
    expect(response.status).toBe(401);
    await vi.waitFor(() => expect(h.recordAccess).toHaveBeenCalledTimes(1));
    expect(h.recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "login", outcome: "failed", meta: expect.objectContaining({ username: "owner" }) }),
    );
  });

  it("records a sign-out, and revokes the Session row behind the cookie", async () => {
    const cookie = signSession({
      username: "owner",
      userId: "user-owner",
      sid: "sess-9",
      role: "owner",
      permissions: [],
      issuedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    });
    await handleAdminLogout(post("/admin/api/auth/logout/", {}, cookie));
    expect(h.sessionRevoke).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "sess-9", revokedAt: null } }));
    await vi.waitFor(() => expect(h.recordAccess).toHaveBeenCalledTimes(1));
    expect(h.recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "logout", outcome: "ok", userId: "user-owner" }),
    );
  });
});

describe("the env owner's session", () => {
  it("is backed by a Session row once the owner has a User row, so it can be revoked", async () => {
    h.findFirst.mockImplementation(async (query) =>
      JSON.stringify(query).includes('"username":"owner"') && !JSON.stringify(query).includes("passwordHash")
        ? { id: "user-owner" }
        : null,
    );
    const response = await handleAdminLogin(post("/admin/api/auth/login/", { username: "owner", password: PASSWORD }));
    expect(response.status).toBe(200);
    expect(h.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: "user-owner" }) }));
    expect(verifySessionToken(sessionCookie(response))).toMatchObject({ username: "owner", userId: "user-owner", sid: "sess-1" });
    await vi.waitFor(() =>
      expect(h.recordAccess).toHaveBeenCalledWith(expect.objectContaining({ kind: "login", outcome: "ok", userId: "user-owner" })),
    );
  });

  it("still signs the owner in with no User row yet: the cutover must not lock them out", async () => {
    const response = await handleAdminLogin(post("/admin/api/auth/login/", { username: "owner", password: PASSWORD }));
    expect(response.status).toBe(200);
    expect(h.sessionCreate).not.toHaveBeenCalled();
    expect(verifySessionToken(sessionCookie(response))?.sid).toBeUndefined();
  });
});

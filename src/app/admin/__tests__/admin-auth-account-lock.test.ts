// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Failed passwords are counted per account across every process, so many IPs
 * cannot share out the guessing. Once locked, the right password gets the same
 * 429 as a wrong one: no "code sent" vs 401 to read the answer from.
 */

const h = vi.hoisted(() => ({ fails: new Map<string, number>() }));

vi.mock("@/lib/rate-limit-shared", () => ({
  sharedHits: async (bucket: string, key: string) => h.fails.get(`${bucket}:${key}`) ?? 0,
  sharedLimit: (bucket: string, limit: number) => async (key: string) => {
    const n = (h.fails.get(`${bucket}:${key}`) ?? 0) + 1;
    h.fails.set(`${bucket}:${key}`, n);
    return n > limit;
  },
}));
vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: async () => null }, session: { create: async () => ({ id: "s" }) } } }));
vi.mock("../_lib/audit", () => ({ recordAccess: vi.fn(async () => true), mutate: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { handleAdminLogin } from "../_lib/admin-auth";

const PASSWORD = "correct horse battery";
let ip = 0;
const login = (password: string, username = "owner") =>
  handleAdminLogin(
    new NextRequest("http://localhost/admin/api/auth/login/", {
      method: "POST",
      // A new address every time: the attacker rotates IPs, so only the account count can stop them.
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-real-ip": `198.51.100.${++ip}` },
      body: JSON.stringify({ username, password }),
    }),
  );

beforeEach(() => {
  h.fails.clear();
  vi.stubEnv("ADMIN_USERNAME", "owner");
  vi.stubEnv("ADMIN_PASSWORD", PASSWORD);
  vi.stubEnv("ADMIN_PASSWORD_HASH", "");
  vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
  vi.stubEnv("BACKEND_URL", "");
  vi.stubEnv("ADMIN_OTP_ENABLED", "false");
});
afterEach(() => vi.unstubAllEnvs());

describe("the per-account lock", () => {
  it("locks after 10 wrong passwords from different IPs, and then refuses the right one too", async () => {
    for (let i = 0; i < 10; i++) expect((await login(`wrong ${i}`)).status).toBe(401);
    expect((await login(PASSWORD)).status).toBe(429);
    expect((await login(PASSWORD, "  OWNER ")).status).toBe(429);
  });

  it("does not count a successful sign-in", async () => {
    for (let i = 0; i < 12; i++) expect((await login(PASSWORD)).status).toBe(200);
  });
});

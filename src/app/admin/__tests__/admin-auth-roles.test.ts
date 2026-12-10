// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A staff sign-in carries what the person can do, worked out from their role
 * (phase17). Before that migration the role column is not there, and a sign-in
 * that failed on it would lock every member of staff out of the console, so the
 * read is retried without it and the level's default role stands in.
 *
 * Mail, database and the access log are mocked: .env points at production.
 */

type Query = { select: { staffMember: { select: Record<string, unknown> } } };

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  roleReadFails: null as unknown,
  reads: [] as Query[],
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findFirst: async (query: Query) => {
        h.reads.push(query);
        if (h.roleReadFails && "role" in query.select.staffMember.select) throw h.roleReadFails;
        return h.row;
      },
    },
    session: { create: async () => ({ id: "sess-1" }), updateMany: async () => ({ count: 1 }) },
    // The phase17 roles are seeded.
    accessRole: { count: async () => 10 },
  },
}));
vi.mock("../_lib/audit", () => ({ recordAccess: vi.fn(async () => true), mutate: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { handleAdminLogin, verifySessionToken } from "../_lib/admin-auth";
import { DEFAULT_ROLES, defaultRoleCapabilities } from "../_lib/capabilities";
import { hashPassword } from "../_lib/password";

const PASSWORD = "correct horse battery";
const SUPPORT = DEFAULT_ROLES.find((role) => role.id === "role_support")!;

let ip = 0;
async function signIn(): Promise<string[]> {
  const response = await handleAdminLogin(
    new NextRequest("http://localhost/admin/api/auth/login/", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-real-ip": `192.0.2.${++ip}` },
      body: JSON.stringify({ username: "ops", password: PASSWORD }),
    }),
  );
  expect(response.status).toBe(200);
  const cookie = response.headers
    .getSetCookie()
    .find((line) => line.startsWith("ibgram_admin_session="))!
    .split(";")[0]!
    .slice("ibgram_admin_session=".length);
  return [...(verifySessionToken(cookie)?.permissions ?? [])].map(String).sort();
}

function staffUser(level: string, staffMember: Record<string, unknown> = {}) {
  return {
    id: "u-ops",
    username: "ops",
    email: "ops@ibgram.com",
    passwordHash: hashPassword(PASSWORD),
    staffMember: { level, status: "active", grants: [], ...staffMember },
  };
}

beforeEach(() => {
  h.row = null;
  h.roleReadFails = null;
  h.reads = [];
  vi.stubEnv("ADMIN_USERNAME", "owner");
  vi.stubEnv("ADMIN_PASSWORD", "the owner's own password");
  vi.stubEnv("ADMIN_PASSWORD_HASH", "");
  vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("BACKEND_URL", "");
  vi.stubEnv("ADMIN_OTP_ENABLED", "false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a staff sign-in", () => {
  it("carries the role's capabilities, not the level's", async () => {
    h.row = staffUser("lead", { role: { id: SUPPORT.id, name: SUPPORT.name, capabilities: [...SUPPORT.capabilities] } });
    expect(await signIn()).toEqual([...SUPPORT.capabilities].sort());
    expect(h.reads[0]!.select.staffMember.select).toHaveProperty("role");
  });

  it("gives someone with no role their level's standard role, plus named grants", async () => {
    // No role is never "nothing": it is the level's standard role (Manager here).
    h.row = staffUser("manager", { role: null, grants: [{ capability: "seo.manage", expiresAt: null, effect: "allow" }] });
    expect(await signIn()).toEqual([...defaultRoleCapabilities("role_manager"), "seo.manage"].sort());
  });

  it("still works before the phase17 migration, on the level's default role without finance", async () => {
    h.roleReadFails = Object.assign(new Error("The column `StaffMember.roleId` does not exist"), { code: "P2022" });
    h.row = staffUser("lead");
    const permissions = await signIn();

    expect(h.reads).toHaveLength(2);
    expect(h.reads[1]!.select.staffMember.select).not.toHaveProperty("role");
    expect(permissions).toEqual([...defaultRoleCapabilities("role_senior_admin")].sort());
    expect(permissions).not.toContain("money.view");
  });
});

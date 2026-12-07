// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * getStaffContext's cutover fallback: a signed-in "owner" with no StaffMember
 * row gets owner access. Only the ADMIN_USERNAME account may: role "owner" is
 * whatever a signed cookie says, and CI's e2e cookie said it for "ci-admin".
 */

const h = vi.hoisted(() => ({ session: null as Record<string, unknown> | null }));

vi.mock("../_lib/admin-auth", () => ({ getAdminSession: async () => h.session }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: async () => null } } }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined }),
}));

const { getStaffContext } = await import("../_lib/access");

const signedInAs = (username: string) => {
  h.session = { username, role: "owner", permissions: [], mfa: true, issuedAt: 0, expiresAt: Date.now() + 60_000 };
};

beforeEach(() => {
  vi.stubEnv("ADMIN_USERNAME", "ibgram24@gmail.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the no-StaffMember owner fallback", () => {
  it("is refused to any other username claiming the owner role", async () => {
    signedInAs("ci-admin");
    expect(await getStaffContext()).toBeNull();
  });

  it("still admits the ADMIN_USERNAME owner before a StaffMember row exists", async () => {
    signedInAs("ibgram24@gmail.com");
    expect(await getStaffContext()).toMatchObject({ staffId: "env:ibgram24@gmail.com", level: "owner" });
  });

  it("is refused to everyone when ADMIN_USERNAME is not set", async () => {
    vi.stubEnv("ADMIN_USERNAME", undefined);
    signedInAs("ibgram24@gmail.com");
    expect(await getStaffContext()).toBeNull();
  });
});

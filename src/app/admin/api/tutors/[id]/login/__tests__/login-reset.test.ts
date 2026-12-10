// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Setting a tutor's password. A tutor whose login is a staff member's is
 * refused: the same password opens the console, and a staff login is changed
 * from People & access, under the hierarchy rules this route does not apply.
 */

const h = vi.hoisted(() => ({
  owner: null as Record<string, unknown> | null,
  update: vi.fn(async () => ({ id: "u-1" })),
  forceSignOut: vi.fn(async () => ({ sessions: 1 })),
}));

vi.mock("../../../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "lead" }) }));
vi.mock("../../../../../_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "s-lead", level: "lead", capabilities: new Set(["access.manage"]) }),
}));
vi.mock("../../../../../_lib/account-control", () => ({ forceSignOut: h.forceSignOut }));
vi.mock("../../../../../_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({ user: { update: h.update } }),
}));
vi.mock("../../../../../_lib/record-scope", () => ({ refuseOutOfScope: async () => null }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findFirst: async () => ({ id: "t-1", userId: "u-1", displayName: "Asha Rao", owner: h.owner }) },
  },
}));
vi.mock("@/lib/cache/revalidation", () => ({
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: async () => ({ ok: true }) }));
vi.mock("@ibgram/authentication", () => ({
  hashPassword: async () => "argon2-hash",
  validatePasswordPolicy: () => ({ valid: true, errors: [], warnings: [] }),
}));

const { PATCH } = await import("../route");

const reset = () =>
  PATCH(
    new Request("http://localhost/admin/api/tutors/t-1/login", {
      method: "PATCH",
      body: JSON.stringify({ password: "Kq7#mVt2xLp9", reason: "Tutor locked out, ticket 4410." }),
    }) as unknown as NextRequest,
    { params: Promise.resolve({ id: "t-1" }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /admin/api/tutors/[id]/login", () => {
  it.each(["active", "paused"])("refuses a login that belongs to a %s staff member, and writes nothing", async (status) => {
    h.owner = { email: "senior@ibgram.com", staffMember: { status }, roles: [] };
    const response = await reset();
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("This login belongs to a staff member. Change it from their People page.");
    expect(h.update).not.toHaveBeenCalled();
    expect(h.forceSignOut).not.toHaveBeenCalled();
  });

  it("refuses the env owner's login, which has a super_admin role but no StaffMember row", async () => {
    h.owner = { email: "owner@ibgram.com", staffMember: null, roles: [{ role: { name: "super_admin" } }] };
    const response = await reset();
    expect(response.status).toBe(409);
    expect(h.update).not.toHaveBeenCalled();
  });

  it.each([
    ["an ordinary tutor", null],
    ["a leaver who still teaches", { status: "offboarded" }],
  ])("resets the password of %s", async (_label, staffMember) => {
    h.owner = { email: "asha@example.com", staffMember, roles: [{ role: { name: "viewer" } }] };
    const response = await reset();
    expect(response.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ data: { passwordHash: "argon2-hash" } }));
  });
});

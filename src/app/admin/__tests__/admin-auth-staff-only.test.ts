// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The backend accepts any account's password. Only staff may turn that into a
 * console sign-in, and a console sign-in is a Session row that logout revokes.
 * Mail, database and the access log are mocked: .env points at production.
 */

const h = vi.hoisted(() => ({
  sendMailRaw: vi.fn(async () => true),
  findFirst: vi.fn<(query: unknown) => Promise<unknown>>(async () => null),
  sessionCreate: vi.fn(async () => ({ id: "sess-1" })),
  sessionUpdateMany: vi.fn(async () => ({ count: 1 })),
}));

vi.mock("@/lib/mail", () => ({
  sendMailRaw: h.sendMailRaw,
  emailLayout: (heading: string, body: string) => `<h1>${heading}</h1>${body}`,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findFirst: h.findFirst },
    session: { create: h.sessionCreate, updateMany: h.sessionUpdateMany },
  },
}));
vi.mock("../_lib/audit", () => ({ recordAccess: vi.fn(async () => true), mutate: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("../_lib/admin-users", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../_lib/admin-users")>()),
  verifyLocalAdminUser: vi.fn(() => null),
  getAdminUsers: vi.fn(() => []),
}));

import { handleAdminLogin, handleAdminLogout, verifySessionToken } from "../_lib/admin-auth";

let ip = 0;
const signIn = (username: string) =>
  handleAdminLogin(
    new NextRequest("http://localhost/admin/api/auth/login/", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-real-ip": `198.51.100.${++ip}` },
      body: JSON.stringify({ username, password: "their own password" }),
    }),
  );

/** The backend accepted the password, for this account. */
function backendAccepts(user: Record<string, unknown>, staffMember: { status: string } | null) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { user } })));
  h.findFirst.mockResolvedValue({ id: user.id, staffMember });
}

const sessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith("ibgram_admin_session="))
    ?.split(";")[0]!
    .slice("ibgram_admin_session=".length);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ADMIN_USERNAME", "owner");
  vi.stubEnv("ADMIN_PASSWORD", "the owner's password");
  vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("BACKEND_URL", "http://backend.test");
  vi.stubEnv("ADMIN_OTP_ENABLED", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("console sign-in through the backend", () => {
  it("a student's correct password gets no code and no cookie", async () => {
    backendAccepts({ id: "u-student", username: "asha.student", email: "asha@example.com", roles: ["student"] }, null);
    const response = await signIn("asha@example.com");

    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });

  it("an active staff member still gets a code", async () => {
    backendAccepts({ id: "u-ops", username: "ops", email: "ops@example.com", roles: ["admin"] }, { status: "active" });
    expect(await (await signIn("ops")).json()).toMatchObject({ otpRequired: true });
  });

  it("a super_admin with no StaffMember row gets a code only as the ADMIN_USERNAME account", async () => {
    // getStaffContext gives no-StaffMember owner access to that username alone.
    backendAccepts({ id: "u-old", username: "old.admin", email: "old@example.com", roles: ["super_admin"] }, null);
    expect((await signIn("old.admin")).status).toBe(401);
    expect(h.sendMailRaw).not.toHaveBeenCalled();

    // The account the seed makes super_admin, signing in by its email.
    backendAccepts({ id: "u-owner", username: "owner", email: "ibgram24@gmail.com", roles: ["super_admin"] }, null);
    expect(await (await signIn("ibgram24@gmail.com")).json()).toMatchObject({ otpRequired: true });
  });

  it("opens a Session row the cookie carries, and logout revokes it", async () => {
    vi.stubEnv("ADMIN_OTP_ENABLED", "false");
    backendAccepts({ id: "u-ops", username: "ops", email: "ops@example.com", roles: ["admin"] }, { status: "active" });
    const token = sessionCookie(await signIn("ops"));

    expect(h.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: "u-ops" }) }));
    expect(verifySessionToken(token)).toMatchObject({ username: "ops", sid: "sess-1" });

    await handleAdminLogout(
      new NextRequest("http://localhost/admin/api/auth/logout/", {
        method: "POST",
        headers: { cookie: `ibgram_admin_session=${token}` },
      }),
    );
    expect(h.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: "sess-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
});

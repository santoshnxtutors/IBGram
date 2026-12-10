import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The access gate end to end (adminplan Phase 1A, `access.test.ts`): the level
 * × capability × scope matrix, plus what the gate leaves behind — a denied row
 * in the access log, presence, and the request id — and the env owner's
 * cutover rule.
 *
 * The real `getStaffContext` runs. A spy on it would not reach the module's own
 * calls, so the session cookie, the staff row and the headers are what each
 * spec sets.
 */

type Grant = { capability: string; expiresAt: Date | null };
type Scope = { kind: string; refId: string; startedAt: Date | null; endedAt: Date | null };

const h = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  idle: false,
  user: null as Record<string, unknown> | null,
  sessionRow: null as Record<string, unknown> | null,
  headers: new Map<string, string>(),
  accessLog: vi.fn(async () => ({})),
  touch: vi.fn(async () => ({ count: 1 })),
}));

vi.mock("../admin-auth", () => ({ getAdminSession: vi.fn(async () => h.session), adminSessionIsIdle: vi.fn(async () => h.idle) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findFirst: vi.fn(async () => h.user) },
    session: { findUnique: vi.fn(async () => h.sessionRow) },
    accessLog: { create: h.accessLog },
    staffMember: { updateMany: h.touch },
    // The phase17 roles are seeded.
    accessRole: { count: async () => 10 },
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (key: string) => h.headers.get(key) ?? null }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const { can, getStaffContext, requireCapability, requireCapabilityForApi } = await import("../access");
const { DEFAULT_ROLE_FOR_LEVEL, defaultRoleCapabilities } = await import("../capabilities");

let staffSeq = 0;

/**
 * A signed-in staff member at `level`; a fresh id each time so presence
 * throttling never leaks between specs. They hold the role the phase17
 * migration gives their level unless `role` names another (null: no role,
 * which is that standard role too).
 */
function signIn(level: string, extra: { grants?: Grant[]; scopes?: Scope[]; role?: string | null } = {}) {
  staffSeq += 1;
  const roleId = extra.role === undefined ? DEFAULT_ROLE_FOR_LEVEL[level as keyof typeof DEFAULT_ROLE_FOR_LEVEL] : extra.role;
  h.session = { username: "asha", role: "viewer", permissions: [], issuedAt: 1, expiresAt: 9_999_999_999_999 };
  h.user = {
    id: "user-1",
    username: "asha",
    email: "asha@ibgram.com",
    staffMember: {
      id: `staff-${staffSeq}`,
      level,
      status: "active",
      role: roleId ? { id: roleId, name: roleId, capabilities: [...defaultRoleCapabilities(roleId)] } : null,
      grants: extra.grants ?? [],
      scopes: extra.scopes ?? [],
    },
  };
  return `staff-${staffSeq}`;
}

const GURGAON: Scope = { kind: "city", refId: "gurgaon", startedAt: null, endedAt: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.session = null;
  h.idle = false;
  h.user = null;
  h.sessionRow = null;
  h.headers.clear();
});

describe("the level × capability × scope matrix", () => {
  it("gives an owner every capability", async () => {
    signIn("owner");
    for (const capability of ["access.manage", "money.approve", "impersonate.write", "data.export"] as const) {
      expect(await can(capability)).toBe(true);
    }
  });

  it("denies what a person's role does not include", async () => {
    signIn("operator", { role: "role_read_only" });
    expect(await can("leads.view")).toBe(true);
    expect(await can("leads.manage")).toBe(false);
    expect(await can("money.view")).toBe(false);
  });

  it("treats a level as a ceiling, never a grant, and gives an L1 with no role the Senior Admin role", async () => {
    signIn("operator", { role: "role_senior_admin" });
    expect(await can("people.edit")).toBe(true);
    expect(await can("automation.manage")).toBe(false);
    signIn("lead", { role: null });
    expect(await can("people.edit")).toBe(true);
    // And the Senior Admin role no longer carries the money the old L1 baseline did.
    expect(await can("money.view")).toBe(false);
  });

  it("honours a live grant and ignores an expired one", async () => {
    signIn("operator", { role: "role_read_only", grants: [{ capability: "money.view", expiresAt: new Date(Date.now() + 3_600_000) }] });
    expect(await can("money.view")).toBe(true);
    signIn("operator", { role: "role_read_only", grants: [{ capability: "money.view", expiresAt: new Date(Date.now() - 1_000) }] });
    expect(await can("money.view")).toBe(false);
  });

  it("refuses a record outside the territory and allows one inside it", async () => {
    signIn("operator", { scopes: [GURGAON] });
    expect(await can("leads.view", { kind: "city", refId: "gurgaon" })).toBe(true);
    expect(await can("leads.view", { kind: "city", refId: "mumbai" })).toBe(false);
    await expect(requireCapability("leads.view", { target: { kind: "city", refId: "mumbai" } })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    // Settled here, so the refusal's log row cannot land in the next spec.
    await vi.waitFor(() => expect(h.accessLog).toHaveBeenCalledTimes(1));
  });

  it("answers 404 to nobody signed in", async () => {
    await expect(requireCapability("leads.view")).rejects.toThrow("NEXT_NOT_FOUND");
    const response = await requireCapabilityForApi("leads.view");
    expect((response as Response).status).toBe(404);
  });

  it("sends a session signed out for being idle back to sign-in, not to a 404", async () => {
    h.idle = true;
    await expect(requireCapability("leads.view")).rejects.toThrow("NEXT_REDIRECT /admin/login/?reason=idle");
  });
});

describe("denials are logged", () => {
  it("writes a denied row naming the capability when a signed-in person is refused", async () => {
    signIn("viewer");
    await expect(requireCapability("money.view")).rejects.toThrow("NEXT_NOT_FOUND");
    await vi.waitFor(() => expect(h.accessLog).toHaveBeenCalledTimes(1));
    expect(h.accessLog.mock.calls[0]).toEqual([
      {
        data: expect.objectContaining({
          kind: "denied",
          outcome: "failed",
          userId: "user-1",
          meta: expect.objectContaining({ capability: "money.view", why: "missing-capability" }),
        }),
      },
    ]);
  });

  it("logs an API refusal and an out-of-scope refusal too", async () => {
    signIn("operator", { scopes: [GURGAON] });
    expect(((await requireCapabilityForApi("money.view")) as Response).status).toBe(404);
    expect(
      ((await requireCapabilityForApi("leads.view", { target: { kind: "city", refId: "mumbai" } })) as Response).status,
    ).toBe(404);
    await vi.waitFor(() => expect(h.accessLog).toHaveBeenCalledTimes(2));
    const whys = h.accessLog.mock.calls.map((call) => (call as unknown as [{ data: { meta: { why: string } } }])[0].data.meta.why);
    expect(whys.sort()).toEqual(["missing-capability", "out-of-scope"]);
  });

  it("does not log an anonymous request, so probing cannot grow the table", async () => {
    await requireCapabilityForApi("money.view");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.accessLog).not.toHaveBeenCalled();
  });
});

describe("the API reason bar", () => {
  it("is the same eight characters requireConfirmed asks for", async () => {
    signIn("owner");
    const short = (await requireCapabilityForApi("access.manage", { reason: "x" })) as Response;
    expect(short.status).toBe(422);
    expect(await short.json()).toEqual({ error: "Write a reason of at least 8 characters." });
    const ctx = await requireCapabilityForApi("access.manage", { reason: "Offboarding Ravi, ticket 77." });
    expect(ctx).not.toBeInstanceOf(Response);
  });

  it("does not ask a read for one", async () => {
    signIn("owner");
    expect(await requireCapabilityForApi("access.manage", { reading: true })).not.toBeInstanceOf(Response);
  });
});

describe("what a request leaves behind", () => {
  it("marks the staff member as seen, at most once a minute", async () => {
    const staffId = signIn("operator");
    // Only this person's writes: markSeen is fire-and-forget, so an earlier
    // spec's can land while this one runs.
    const touches = () =>
      h.touch.mock.calls.filter((call) => (call as unknown as [{ where: { id: string } }])[0].where.id === staffId).length;
    await getStaffContext();
    await vi.waitFor(() => expect(touches()).toBe(1));
    await getStaffContext();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(touches()).toBe(1);
  });

  it("carries the proxy's request id, or mints one when it is missing or malformed", async () => {
    signIn("operator");
    h.headers.set("x-request-id", "req-7f3a.9");
    expect((await getStaffContext())?.requestId).toBe("req-7f3a.9");
    h.headers.set("x-request-id", "not a request id; DROP TABLE");
    expect((await getStaffContext())?.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("the env owner during the cutover", () => {
  function signInAsEnvOwner(sid?: string) {
    vi.stubEnv("ADMIN_USERNAME", "owner");
    h.session = { username: "owner", role: "owner", permissions: [], issuedAt: 1, expiresAt: 9_999_999_999_999, sid };
  }

  it("is admitted with no User row yet, since there is nothing to hang a session on", async () => {
    signInAsEnvOwner();
    expect((await getStaffContext())?.level).toBe("owner");
  });

  it("still admits an older cookie with no sid, which expires on its own", async () => {
    // Refusing it would also refuse the cookie e2e/admin-auth.setup.ts signs;
    // it goes with this whole branch once the owner has a StaffMember row.
    signInAsEnvOwner();
    h.user = { id: "user-owner", username: "owner", email: null, staffMember: null };
    expect((await getStaffContext())?.userId).toBe("user-owner");
  });

  it("is refused a sid whose Session row belongs to someone else", async () => {
    signInAsEnvOwner("sid-1");
    h.user = { id: "user-owner", username: "owner", email: null, staffMember: null };
    h.sessionRow = { userId: "someone-else", revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000) };
    expect(await getStaffContext()).toBeNull();
  });

  it("is admitted on a live Session row, and refused once it is revoked", async () => {
    signInAsEnvOwner("sid-1");
    h.user = { id: "user-owner", username: "owner", email: null, staffMember: null };
    h.sessionRow = { userId: "user-owner", revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000) };
    expect((await getStaffContext())?.userId).toBe("user-owner");
    h.sessionRow = { userId: "user-owner", revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) };
    expect(await getStaffContext()).toBeNull();
  });
});

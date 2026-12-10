// @vitest-environment node
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The dashboard's half of view-as: `viewAsSession()` decides whether a request
 * is served as someone else, and refuses the writes a read-only session may
 * not make. `getServerUser()` asks it first, so these cases are what every
 * dashboard page, server action and route handler under the ticket inherits.
 */

const SECRET = "test-secret-for-view-as-specs";
vi.stubEnv("ADMIN_SESSION_SECRET", SECRET);

const h = vi.hoisted(() => ({
  cookie: null as string | null,
  headers: {} as Record<string, string>,
  db: {
    session: { findUnique: vi.fn() },
    staffMember: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    // The phase17 roles are seeded.
    accessRole: { count: vi.fn(async () => 10) },
  },
  recordAccess: vi.fn(async () => true),
  staffContext: vi.fn(),
  adminSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(h.headers),
  cookies: async () => ({
    get: (name: string) => (name === "ibgram_admin_impersonation" && h.cookie ? { value: h.cookie } : undefined),
  }),
}));
vi.mock("@/lib/db", () => ({ prisma: h.db }));
vi.mock("../audit", () => ({ recordAccess: h.recordAccess }));
vi.mock("../access", () => ({ getStaffContext: h.staffContext }));
vi.mock("../admin-auth", () => ({ getAdminSession: h.adminSession }));

const { viewAsSession, startImpersonation, ImpersonationError } = await import("../impersonation");
type Ticket = import("../impersonation-ticket").ImpersonationTicket;

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  const now = Date.now();
  return {
    actorUserId: "user-owner",
    actorUsername: "owner",
    actorStaffId: "staff-owner",
    actorSessionId: "session-owner",
    targetUserId: "user-priya",
    targetLabel: "Priya Shah",
    targetKind: "student",
    returnTo: "/admin/students/sp-1/",
    canWrite: false,
    issuedAt: now,
    expiresAt: now + 10 * 60_000,
    nonce: "n-1",
    ...overrides,
  };
}

function sign(value: Ticket, secret = SECRET): string {
  const payload = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

const liveSession = { userId: "user-owner", revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000) };
const ownerStaff = { userId: "user-owner", level: "owner", status: "active", grants: [], user: { email: "owner@ibgram.com" } };
const priya = {
  id: "user-priya",
  email: "priya@example.com",
  username: "priya",
  firstName: "Priya",
  lastName: "Shah",
  avatarUrl: null,
  accountType: "student",
  deletedAt: null,
  staffMember: null,
  tutorProfile: null,
  roles: [{ role: { name: "student", permissions: [{ permission: { name: "bookings.create" } }] } }],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.headers = { "x-pathname": "/student/payments/", "user-agent": "vitest" };
  h.cookie = sign(ticket());
  h.db.session.findUnique.mockResolvedValue(liveSession);
  h.db.staffMember.findUnique.mockResolvedValue(ownerStaff);
  h.db.user.findUnique.mockResolvedValue(priya);
});

describe("viewAsSession — which tickets are honoured", () => {
  it("serves a read as the target and logs it against the real actor", async () => {
    const view = await viewAsSession();

    expect(view?.user).toMatchObject({ id: "user-priya", accountType: "student", roles: ["student"] });
    expect(view?.user.permissions).toEqual(["bookings.create"]);
    expect(view?.ticket.canWrite).toBe(false);
    expect(h.recordAccess).toHaveBeenCalledTimes(1);
    expect(h.recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "impersonate.request",
        outcome: "ok",
        userId: "user-owner",
        email: "owner@ibgram.com",
        meta: expect.objectContaining({ targetUserId: "user-priya", path: "/student/payments/", write: false }),
      }),
    );
  });

  it("refuses a request whose access-log row could not be written, rather than serving it unlogged", async () => {
    h.recordAccess.mockResolvedValueOnce(false);
    await expect(viewAsSession()).rejects.toThrow(/log could not be written/);
  });

  it("ignores an expired ticket without touching the database", async () => {
    h.cookie = sign(ticket({ issuedAt: Date.now() - 3_600_000, expiresAt: Date.now() - 1_000 }));
    await expect(viewAsSession()).resolves.toBeNull();
    expect(h.db.session.findUnique).not.toHaveBeenCalled();
    expect(h.recordAccess).not.toHaveBeenCalled();
  });

  it("ignores a tampered ticket — a different target, or writes switched on", async () => {
    const [payload, signature] = sign(ticket()).split(".");
    const forged = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Ticket;
    forged.targetUserId = "user-someone-else";
    forged.canWrite = true;
    h.cookie = `${Buffer.from(JSON.stringify(forged), "utf8").toString("base64url")}.${signature}`;

    await expect(viewAsSession()).resolves.toBeNull();
    expect(h.db.user.findUnique).not.toHaveBeenCalled();
  });

  it("ignores a ticket signed with another secret", async () => {
    h.cookie = sign(ticket(), "attacker-secret");
    await expect(viewAsSession()).resolves.toBeNull();
  });

  it("refuses a target that is now a staff account, or deleted", async () => {
    h.db.user.findUnique.mockResolvedValue({ ...priya, staffMember: { id: "staff-x" } });
    await expect(viewAsSession()).resolves.toBeNull();

    h.db.user.findUnique.mockResolvedValue({ ...priya, deletedAt: new Date() });
    await expect(viewAsSession()).resolves.toBeNull();
    expect(h.recordAccess).not.toHaveBeenCalled();
  });

  it("refuses a ticket whose console sign-in is someone else's, revoked or expired", async () => {
    h.db.session.findUnique.mockResolvedValue({ ...liveSession, userId: "user-other" });
    await expect(viewAsSession()).resolves.toBeNull();

    h.db.session.findUnique.mockResolvedValue({ ...liveSession, revokedAt: new Date() });
    await expect(viewAsSession()).resolves.toBeNull();

    h.db.session.findUnique.mockResolvedValue({ ...liveSession, expiresAt: new Date(Date.now() - 1) });
    await expect(viewAsSession()).resolves.toBeNull();
  });

  it("refuses once the actor is paused, demoted, or loses the capability", async () => {
    h.db.staffMember.findUnique.mockResolvedValue({ ...ownerStaff, status: "paused" });
    await expect(viewAsSession()).resolves.toBeNull();

    // A manager granted `impersonate` is still not an owner or a lead.
    h.db.staffMember.findUnique.mockResolvedValue({
      ...ownerStaff,
      level: "manager",
      grants: [{ capability: "impersonate", expiresAt: null }],
    });
    await expect(viewAsSession()).resolves.toBeNull();

    // A lead whose grant lapsed.
    h.db.staffMember.findUnique.mockResolvedValue({
      ...ownerStaff,
      level: "lead",
      grants: [{ capability: "impersonate", expiresAt: new Date(Date.now() - 1_000) }],
    });
    await expect(viewAsSession()).resolves.toBeNull();
  });

  it("refuses a lead holding impersonate without money.view: the dashboard shows the target's payments", async () => {
    h.db.staffMember.findUnique.mockResolvedValue({ ...ownerStaff, level: "lead", role: { capabilities: ["impersonate"] } });
    await expect(viewAsSession()).resolves.toBeNull();

    // A block on money.view ends a running session on the next request.
    h.db.staffMember.findUnique.mockResolvedValue({
      ...ownerStaff,
      level: "lead",
      role: { capabilities: ["impersonate", "money.view"] },
      grants: [{ capability: "money.view", expiresAt: null, effect: "deny" }],
    });
    await expect(viewAsSession()).resolves.toBeNull();
  });

  it("takes a lead's impersonate from their role, and still reads them before the role column exists", async () => {
    h.db.staffMember.findUnique.mockResolvedValue({ ...ownerStaff, level: "lead", role: { capabilities: ["impersonate", "money.view"] } });
    await expect(viewAsSession()).resolves.not.toBeNull();
    expect(h.db.staffMember.findUnique.mock.calls[0]![0].select).toHaveProperty("role");

    h.db.staffMember.findUnique.mockResolvedValue({ ...ownerStaff, level: "lead", role: { capabilities: ["people.view"] } });
    await expect(viewAsSession()).resolves.toBeNull();

    // Before phase17: read again without the role, and a named grant still counts.
    h.db.staffMember.findUnique.mockClear();
    h.db.staffMember.findUnique
      .mockRejectedValueOnce(Object.assign(new Error("The column `StaffMember.roleId` does not exist"), { code: "P2022" }))
      .mockResolvedValueOnce({
        ...ownerStaff,
        level: "lead",
        grants: [
          { capability: "impersonate", expiresAt: null },
          { capability: "money.view", expiresAt: null },
        ],
      });
    await expect(viewAsSession()).resolves.not.toBeNull();
    expect(h.db.staffMember.findUnique.mock.calls[1]![0].select).not.toHaveProperty("role");
  });
});

describe("viewAsSession — the write guard", () => {
  it("refuses a server action in a read-only session, and logs the refusal first", async () => {
    h.headers = { ...h.headers, "next-action": "7f3a9c", "content-type": "text/plain;charset=UTF-8" };

    await expect(viewAsSession()).rejects.toBeInstanceOf(ImpersonationError);
    expect(h.recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "impersonate.request",
        outcome: "failed",
        userId: "user-owner",
        meta: expect.objectContaining({ write: true, action: "7f3a9c" }),
      }),
    );
  });

  it("refuses an upload posted to a dashboard route", async () => {
    h.headers = { ...h.headers, "content-type": "multipart/form-data; boundary=x", "content-length": "2048" };
    await expect(viewAsSession()).rejects.toThrow(/read-only/);
  });

  it("lets a write through only with the ticket's opt-in AND the second grant", async () => {
    h.headers = { ...h.headers, "next-action": "7f3a9c" };
    h.cookie = sign(ticket({ canWrite: true }));

    const view = await viewAsSession();
    expect(view?.ticket.canWrite).toBe(true);
    expect(h.recordAccess).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ok" }));
  });

  it("stops writing the moment the second grant is revoked, ticket or not", async () => {
    h.headers = { ...h.headers, "next-action": "7f3a9c" };
    h.cookie = sign(ticket({ canWrite: true }));
    h.db.staffMember.findUnique.mockResolvedValue({
      ...ownerStaff,
      level: "lead",
      grants: [
        { capability: "impersonate", expiresAt: null },
        { capability: "money.view", expiresAt: null },
      ],
    });

    await expect(viewAsSession()).rejects.toBeInstanceOf(ImpersonationError);
  });
});

describe("startImpersonation", () => {
  const owner = {
    staffId: "staff-owner",
    scopes: [],
    userId: "user-owner",
    username: "owner",
    email: "owner@ibgram.com",
    level: "owner",
    capabilities: new Set(["impersonate", "impersonate.write", "money.view"]),
    ip: null,
    userAgent: null,
  };

  beforeEach(() => {
    h.cookie = null;
    h.staffContext.mockResolvedValue(owner);
    h.adminSession.mockResolvedValue({ username: "owner", sid: "session-owner" });
  });

  it("binds the ticket to the staff record, the sign-in, the target and a 30-minute expiry", async () => {
    const before = Date.now();
    const { ticket: minted, token } = await startImpersonation({
      targetUserId: "user-priya",
      reason: "Parent reported the payments page is blank.",
      returnTo: "/admin/students/sp-1",
    });

    expect(minted).toMatchObject({
      actorUserId: "user-owner",
      actorStaffId: "staff-owner",
      actorSessionId: "session-owner",
      targetUserId: "user-priya",
      targetKind: "student",
      returnTo: "/admin/students/sp-1/",
      canWrite: false,
    });
    expect(minted.expiresAt - before).toBeLessThanOrEqual(30 * 60_000 + 1_000);
    expect(token.split(".")).toHaveLength(2);
    expect(h.recordAccess).toHaveBeenCalledWith(expect.objectContaining({ kind: "impersonate.start" }));
  });

  it("refuses a staff target", async () => {
    h.db.user.findUnique.mockResolvedValue({ ...priya, staffMember: { id: "staff-x" } });
    await expect(
      startImpersonation({ targetUserId: "user-priya", reason: "Checking what they see here." }),
    ).rejects.toThrow(/Staff accounts cannot be impersonated/);
  });

  it("refuses to nest a second session inside a live one", async () => {
    h.cookie = sign(ticket());
    await expect(
      startImpersonation({ targetUserId: "user-priya", reason: "Checking what they see here." }),
    ).rejects.toThrow(/Stop the current impersonation/);
  });

  it("refuses writes without the second grant, and a sign-in with nothing to bind to", async () => {
    h.staffContext.mockResolvedValue({ ...owner, level: "lead", capabilities: new Set(["impersonate", "money.view"]) });
    await expect(
      startImpersonation({ targetUserId: "user-priya", reason: "Checking what they see here.", canWrite: true }),
    ).rejects.toThrow(/second grant/);

    h.staffContext.mockResolvedValue({ ...owner, staffId: "env:owner" });
    await expect(
      startImpersonation({ targetUserId: "user-priya", reason: "Checking what they see here." }),
    ).rejects.toThrow(/staff record/);
  });

  it("refuses a lead holding impersonate without money.view, and mints no ticket", async () => {
    h.staffContext.mockResolvedValue({ ...owner, level: "lead", capabilities: new Set(["impersonate"]) });
    await expect(
      startImpersonation({ targetUserId: "user-priya", reason: "Checking what they see here." }),
    ).rejects.toThrow("View-as shows the person's payments and earnings, so it also needs See money (money.view).");
    expect(h.recordAccess).not.toHaveBeenCalled();
  });

  it("does not trust a returnTo outside a student or tutor record", async () => {
    const { ticket: minted } = await startImpersonation({
      targetUserId: "user-priya",
      reason: "Checking what they see here.",
      returnTo: "https://evil.example/admin/students/x",
    });
    expect(minted.returnTo).toBe("/admin/dashboard/");
  });
});

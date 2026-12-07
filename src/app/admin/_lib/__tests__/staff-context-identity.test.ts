// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who getStaffContext decides is signed in, and what it records about them.
 *
 * The database is an in-memory table whose `where` is actually evaluated,
 * rows in insertion (heap) order, so a lookup that matches two people returns
 * the older one, as Postgres usually does.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

const h = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  users: [] as Row[],
  sessionRow: null as { userId: string; revokedAt: Date | null; expiresAt: Date } | null,
  headers: new Map<string, string>(),
}));

const matches = (row: Row, where: Where): boolean =>
  Object.entries(where).every(([key, value]) =>
    key === "OR" ? (value as Where[]).some((branch) => matches(row, branch)) : row[key] === value,
  );

vi.mock("../admin-auth", () => ({ getAdminSession: async () => h.session }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findFirst: async ({ where }: { where: Where }) => h.users.find((row) => matches(row, where)) ?? null },
    session: { findUnique: async () => h.sessionRow },
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => h.headers.get(name) ?? null }),
  cookies: async () => ({ get: () => undefined }),
}));

const { getStaffContext } = await import("../access");

const staffRow = (id: string, username: string, email: string, level: string) => ({
  id: `u-${id}`,
  username,
  email,
  deletedAt: null,
  staffMember: { id: `s-${id}`, level, status: "active", grants: [], scopes: [] },
});

const signedInAs = (username: string, extra: Record<string, unknown> = {}) => {
  h.session = { username, role: "viewer", permissions: [], issuedAt: 0, expiresAt: Date.now() + 60_000, ...extra };
};

beforeEach(() => {
  h.users = [];
  h.sessionRow = null;
  h.headers.clear();
});

describe("getStaffContext", () => {
  it("resolves a session by username only, so a username set to the owner's email is not the owner", async () => {
    h.users = [
      staffRow("owner", "owner", "owner@ibgram.com", "owner"),
      staffRow("attacker", "owner@ibgram.com", "attacker@example.com", "viewer"),
    ];
    signedInAs("owner@ibgram.com");

    expect(await getStaffContext()).toMatchObject({ staffId: "s-attacker", level: "viewer" });
  });

  it("records the address nginx saw, not the first X-Forwarded-For entry the client wrote", async () => {
    h.users = [staffRow("ops", "ops", "ops@ibgram.com", "manager")];
    h.headers.set("x-forwarded-for", "6.6.6.6, 1.2.3.4");
    h.headers.set("x-real-ip", "1.2.3.4");
    signedInAs("ops");

    expect((await getStaffContext())?.ip).toBe("1.2.3.4");
  });

  it("refuses a cookie whose Session row was revoked, or belongs to someone else", async () => {
    h.users = [staffRow("ops", "ops", "ops@ibgram.com", "manager")];
    signedInAs("ops", { sid: "sess-1" });
    const live = { userId: "u-ops", revokedAt: null, expiresAt: new Date(Date.now() + 60_000) };

    h.sessionRow = live;
    expect(await getStaffContext()).toMatchObject({ staffId: "s-ops" });

    h.sessionRow = { ...live, revokedAt: new Date() };
    expect(await getStaffContext()).toBeNull();

    h.sessionRow = { ...live, userId: "u-someone-else" };
    expect(await getStaffContext()).toBeNull();
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * POST /admin/api/users adds a user to the local JSON store. It must not add one
 * named like a database account: getStaffContext resolves a session by
 * username, so that JSON user would sign in with the account's access. The
 * gate, the audit wrapper and the database are mocked, and mutateAs never runs
 * the write, so the real store file is not touched.
 */

const h = vi.hoisted(() => ({
  findFirst: vi.fn<(query: unknown) => Promise<unknown>>(async () => null),
  mutateAs: vi.fn(async () => ({ id: "new-user" })),
}));

vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: h.findFirst } } }));
vi.mock("../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "owner", role: "owner", permissions: [] }) }));
vi.mock("../_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "staff-1" }),
}));
vi.mock("../_lib/audit", () => ({ mutateAs: h.mutateAs }));

import { POST } from "../api/users/route";

const create = () =>
  POST(
    new NextRequest("http://localhost/admin/api/users/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Rhea Ops", email: "Rhea@Example.com", username: "rhea", password: "long enough", reason: "New ops hire" }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.findFirst.mockResolvedValue(null);
});

describe("creating a JSON-store admin user", () => {
  it("is refused when a database account has that username or email, in any case", async () => {
    h.findFirst.mockResolvedValue({ id: "u-rhea" });
    const response = await create();

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "A user with this username or email already exists." });
    expect(h.mutateAs).not.toHaveBeenCalled();
    const insensitive = (equals: string) => ({ equals, mode: "insensitive" });
    expect(h.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { username: insensitive("rhea") },
          { email: insensitive("rhea") },
          { username: insensitive("Rhea@Example.com") },
          { email: insensitive("Rhea@Example.com") },
        ],
      },
      select: { id: true },
    });
  });

  it("goes ahead when neither is taken", async () => {
    expect((await create()).status).toBe(201);
    expect(h.mutateAs).toHaveBeenCalledOnce();
  });
});

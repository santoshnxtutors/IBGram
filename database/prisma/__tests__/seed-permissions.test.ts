// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ROLE_PERMISSION_MAP } from "../../../shared/src";

/**
 * The viewer role, and how its old grants leave production.
 *
 * Every public signup is given "viewer", and it carried every `*.read`
 * permission: users.read and audit.read are the whole user directory and the
 * admin audit trail through /api/backend/*. Emptying the map is half the fix.
 * The seed only ever upserted, so the rows already in the database stayed, and
 * the deploy runs the seed: it has to delete what the map no longer grants.
 */

type Args = { create?: { name?: string; code?: string }; where?: Record<string, unknown> };

const h = vi.hoisted(() => {
  const calls: Array<{ model: string; method: string; args: Args }> = [];
  const disconnect = vi.fn(async () => {});
  // A user lookup answers with these ids: { email: "x" } finds "x"'s account.
  const users: { byEmail: { id: string } | null; byUsername: { id: string } | null } = {
    byEmail: null,
    byUsername: null,
  };
  // Any model, any method: the seed touches a dozen tables and only two matter here.
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args: Args) => {
          calls.push({ model: name, method, args });
          if (method === "findUnique") {
            if (name !== "user") return null;
            return args.where && "email" in args.where ? users.byEmail : users.byUsername;
          }
          const label = args?.create?.name ?? args?.create?.code ?? "row";
          return { id: `${name}:${label}`, name: args?.create?.name };
        },
      },
    );
  class PrismaClient {
    constructor() {
      return new Proxy({}, { get: (_target, prop: string) => (prop === "$disconnect" ? disconnect : model(prop)) });
    }
  }
  return { calls, disconnect, users, PrismaClient };
});

vi.mock("@prisma/client", () => ({ PrismaClient: h.PrismaClient }));
vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("../../../authentication/src/password", () => ({ hashPassword: async () => "hashed" }));

// The seed runs main() on import. This repo's .env points at PRODUCTION, and a
// real Prisma client reads it by itself, so if the mock above ever stopped
// matching, an import would seed the live database. Neither dotenv nor Prisma
// overrides a variable that is already set: this makes that case fail to
// connect instead.
beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://127.0.0.1:1/never");
  vi.stubEnv("ADMIN_EMAIL", "Owner.Secret@Example.com");
  vi.stubEnv("ADMIN_USERNAME", "owner-secret-name");
  vi.stubEnv("ADMIN_PASSWORD", "not-a-real-password");
  h.calls.length = 0;
  h.disconnect.mockClear();
  h.users.byEmail = null;
  h.users.byUsername = null;
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function runSeed() {
  await import("../seed");
  await vi.waitFor(() => expect(h.disconnect).toHaveBeenCalled());
}

describe("the viewer role", () => {
  it("grants nothing, because anyone who signs up holds it", () => {
    expect(ROLE_PERMISSION_MAP.viewer).toEqual([]);
  });

  it("loses the grants already in the database on the next seed, and keeps every mapped one", async () => {
    await runSeed();

    const pruned = h.calls.filter((c) => c.model === "rolePermission" && c.method === "deleteMany");
    const prunedFor = (role: string) => pruned.find((c) => c.args.where?.roleId === `role:${role}`)?.args.where;

    // `notIn: []` matches every row, so all of viewer's old grants go.
    expect(prunedFor("viewer")).toEqual({ roleId: "role:viewer", permission: { name: { notIn: [] } } });
    // A role is pruned only down to what the map lists for it.
    expect(prunedFor("editor")).toEqual({
      roleId: "role:editor",
      permission: { name: { notIn: [...ROLE_PERMISSION_MAP.editor] } },
    });
    expect(
      h.calls.some(
        (c) =>
          c.model === "rolePermission" &&
          c.method === "upsert" &&
          (c.args.where?.roleId_permissionId as { roleId: string }).roleId === "role:viewer",
      ),
    ).toBe(false);
  });
});

describe("the admin email conflict warning", () => {
  it("names the problem without printing the admin's email or username into the deploy log", async () => {
    h.users.byEmail = { id: "someone-else" };
    h.users.byUsername = { id: "admin" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await runSeed();

    expect(warn).toHaveBeenCalledTimes(1);
    const text = warn.mock.calls.flat().join(" ").toLowerCase();
    expect(text).toContain("admin_email already belongs to another account");
    expect(text).not.toContain("owner.secret@example.com");
    expect(text).not.toContain("owner-secret-name");
    expect(text).not.toContain("someone-else");
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The one place that decides whether a role read means "roles are not set up
 * yet" (use the level's default role) or "use the stored roles". Getting the
 * first wrong locks every member of staff out of sign-in; getting the second
 * wrong silently changes what people can do during an outage.
 */

const h = vi.hoisted(() => ({ count: vi.fn<() => Promise<number>>() }));
vi.mock("@/lib/db", () => ({ prisma: { accessRole: { count: h.count } } }));

const { resetRolesSeededForTests, roleOf, rolesSeeded, withRoleFallback } = await import("../role-columns");

const coded = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  resetRolesSeededForTests();
  h.count.mockReset();
  h.count.mockResolvedValue(10);
});

describe("withRoleFallback", () => {
  it("reads with roles when the columns are there and the roles are seeded", async () => {
    const query = vi.fn(async (withRoles: boolean) => (withRoles ? "with" : "without"));
    expect(await withRoleFallback(query)).toEqual({ result: "with", rolesReady: true });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("treats columns with no roles in them (a pushed schema) as not ready", async () => {
    h.count.mockResolvedValue(0);
    expect(await withRoleFallback(async () => "with")).toEqual({ result: "with", rolesReady: false });
  });

  it.each(["P2021", "P2022", "42P01", "42703"])("retries without roles on %s", async (code) => {
    const query = vi.fn(async (withRoles: boolean) => {
      if (withRoles) throw coded(code);
      return "without";
    });
    expect(await withRoleFallback(query)).toEqual({ result: "without", rolesReady: false });
    expect(query.mock.calls).toEqual([[true], [false]]);
  });

  it("also sees through Prisma's wrapping of the driver error", async () => {
    const query = vi.fn(async (withRoles: boolean) => {
      if (withRoles) throw Object.assign(new Error("wrapped"), { cause: coded("42703") });
      return "without";
    });
    expect((await withRoleFallback(query)).rolesReady).toBe(false);
  });

  it.each(["P1001", "P2002", "P2025", "53300"])("does not retry on %s: that failure is real", async (code) => {
    const query = vi.fn(async () => {
      throw coded(code);
    });
    await expect(withRoleFallback(query)).rejects.toThrow(code);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("lets the retry's own failure through", async () => {
    const query = vi.fn(async (withRoles: boolean) => {
      throw coded(withRoles ? "P2022" : "P1001");
    });
    await expect(withRoleFallback(query)).rejects.toThrow("P1001");
  });
});

describe("rolesSeeded", () => {
  it("remembers a yes for good", async () => {
    expect(await rolesSeeded(1_000)).toBe(true);
    expect(await rolesSeeded(10_000_000)).toBe(true);
    expect(h.count).toHaveBeenCalledTimes(1);
  });

  it("asks again about a no at most once a minute", async () => {
    h.count.mockResolvedValue(0);
    expect(await rolesSeeded(1_000)).toBe(false);
    expect(await rolesSeeded(59_999)).toBe(false);
    expect(h.count).toHaveBeenCalledTimes(1);
    h.count.mockResolvedValue(10);
    expect(await rolesSeeded(61_000)).toBe(true);
    expect(h.count).toHaveBeenCalledTimes(2);
  });

  it("says no without the table, and yes when it cannot tell: the stored roles are the normal path", async () => {
    h.count.mockRejectedValue(coded("P2021"));
    expect(await rolesSeeded(1_000)).toBe(false);
    resetRolesSeededForTests();
    h.count.mockRejectedValue(coded("P1001"));
    expect(await rolesSeeded(1_000)).toBe(true);
  });
});

describe("roleOf", () => {
  const role = { capabilities: ["leads.view"] };

  it("is undefined before the migration, so the level's default role stands in", () => {
    expect(roleOf({ role }, false)).toBeUndefined();
    expect(roleOf(null, false)).toBeUndefined();
  });

  it("is never null: no role is undefined too, so their level's standard role stands in", () => {
    expect(roleOf({ role: null }, true)).toBeUndefined();
    expect(roleOf({}, true)).toBeUndefined();
    expect(roleOf(null, true)).toBeUndefined();
  });

  it("is their role once roles are read", () => {
    expect(roleOf({ role }, true)).toBe(role);
  });
});

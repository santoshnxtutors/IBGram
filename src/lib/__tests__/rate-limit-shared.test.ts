// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ready: false,
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: async () => h.ready }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: h.queryRaw, $executeRaw: h.executeRaw } }));

const { sharedLimit, sweepRateLimits } = await import("../rate-limit-shared");

/** The SQL text and bound values of one tagged-template call. */
const call = (fn: typeof h.queryRaw, index = 0) => {
  const [strings, ...values] = fn.mock.calls[index] as [TemplateStringsArray, ...unknown[]];
  return { sql: strings.join("?"), values };
};

beforeEach(() => {
  h.ready = false;
  h.queryRaw.mockReset();
  h.executeRaw.mockReset();
});

describe("sharedLimit", () => {
  it("counts in this process until the table exists, exactly as perKeyLimit did", async () => {
    const tooMany = sharedLimit("contact", 2, 60_000);
    expect(await tooMany("1.2.3.4")).toBe(false);
    expect(await tooMany("1.2.3.4")).toBe(false);
    expect(await tooMany("1.2.3.4")).toBe(true);
    expect(await tooMany("5.6.7.8")).toBe(false);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("counts in Postgres once the table exists, one upsert per attempt keyed by bucket", async () => {
    h.ready = true;
    const tooMany = sharedLimit("reviews", 5, 60 * 60_000);

    h.queryRaw.mockResolvedValueOnce([{ count: 5 }]);
    expect(await tooMany("1.2.3.4")).toBe(false);
    h.queryRaw.mockResolvedValueOnce([{ count: 6 }]);
    expect(await tooMany("1.2.3.4")).toBe(true);

    const { sql, values } = call(h.queryRaw);
    expect(sql).toContain('INSERT INTO "RateLimitHit"');
    expect(sql).toContain('ON CONFLICT ("key") DO UPDATE');
    expect(sql).toContain('RETURNING "count"');
    expect(values).toEqual(["reviews:1.2.3.4", 60 * 60_000]);
  });

  it("lets a database error through instead of waving the attempt past", async () => {
    h.ready = true;
    h.queryRaw.mockRejectedValueOnce(new Error("connection reset"));
    await expect(sharedLimit("payment", 10, 60_000)("1.2.3.4")).rejects.toThrow("connection reset");
  });
});

describe("sweepRateLimits", () => {
  it("does nothing before the migration", async () => {
    expect(await sweepRateLimits(new Date("2026-12-08T10:00:00Z"))).toEqual({ deleted: 0 });
    expect(h.executeRaw).not.toHaveBeenCalled();
  });

  it("deletes a bounded batch of windows that lapsed over an hour ago", async () => {
    h.ready = true;
    h.executeRaw.mockResolvedValueOnce(42);
    expect(await sweepRateLimits(new Date("2026-12-08T10:00:00Z"))).toEqual({ deleted: 42 });

    const { sql, values } = call(h.executeRaw);
    expect(sql).toContain('DELETE FROM "RateLimitHit"');
    expect(sql).toContain("LIMIT");
    expect(values).toEqual([new Date("2026-12-08T09:00:00Z"), 5_000]);
  });
});

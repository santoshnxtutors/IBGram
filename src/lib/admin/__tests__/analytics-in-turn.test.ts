// @vitest-environment node
import { expect, it, vi } from "vitest";

/**
 * One refresh of the admin overview used to run up to six groups of reads at
 * once, and on a small pool that was every connection the site had. Here a
 * plain query or a whole `$transaction` array holds one pooled connection
 * while it runs, as it does in Prisma; the overview must never hold two.
 */
const h = vi.hoisted(() => {
  const pool = { inUse: 0, peak: 0, queries: 0 };
  async function hold<T>(value: T): Promise<T> {
    pool.inUse += 1;
    pool.queries += 1;
    pool.peak = Math.max(pool.peak, pool.inUse);
    await new Promise((resolve) => setTimeout(resolve, 1));
    pool.inUse -= 1;
    return value;
  }
  /** Lazy, like a PrismaPromise: nothing runs until it is awaited or batched. */
  const query = (value: unknown) => ({
    value,
    then: (ok: (value: unknown) => unknown, fail: (error: unknown) => unknown) => hold(value).then(ok, fail),
  });
  const empty: Record<string, unknown> = { count: 0, aggregate: { _sum: { amount: null } } };
  const model = new Proxy({}, { get: (_target, method: string) => () => query(method in empty ? empty[method] : []) });
  const prisma = new Proxy(
    {},
    {
      get: (_target, key: string) => {
        if (key === "then") return undefined;
        if (key === "$transaction") return (items: Array<{ value: unknown }>) => hold(items.map((item) => item.value));
        if (key === "$queryRaw") return () => query([]);
        return model;
      },
    },
  );
  return { pool, prisma };
});

vi.mock("@/lib/db", () => ({ prisma: h.prisma }));
vi.mock("next/cache", () => ({ unstable_cache: (compute: () => unknown) => compute }));

const { getAdminAnalytics } = await import("../analytics");

it("runs the overview's reads one connection at a time", async () => {
  const analytics = await getAdminAnalytics();

  expect(analytics.state).toBe("ok");
  expect(analytics.degraded).toEqual([]);
  expect(h.pool.queries).toBeGreaterThan(10);
  expect(h.pool.peak).toBe(1);
});

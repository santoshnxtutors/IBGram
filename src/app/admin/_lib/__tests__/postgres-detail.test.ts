import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), $queryRawUnsafe: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

import { loadPostgresDetail, PG_STAT_STATEMENTS_HOW_TO } from "../platform-admin";

const BASE = {
  waitingLocks: 2,
  deadTuples: [{ table: "Notification", live: 800, dead: 200, lastAutovacuum: "2026-12-08T09:00:00+00:00" }],
  blocked: [{ pid: 4242, blockedBy: [17], seconds: 12 }],
  longTransactions: [{ pid: 17, state: "idle in transaction", seconds: 95, application: "prisma" }],
};

beforeEach(() => vi.clearAllMocks());

describe("loadPostgresDetail", () => {
  it("explains how to enable pg_stat_statements when it is not installed, and still reads the rest", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: null }]);

    const result = await loadPostgresDetail();
    if (!result.ok) throw new Error(result.reason);
    const { detail } = result;

    expect(detail.statements).toEqual({
      ok: false,
      reason: "The pg_stat_statements extension is not installed in this database.",
      howTo: PG_STAT_STATEMENTS_HOW_TO,
    });
    expect(db.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(detail.waitingLocks).toBe(2);
    expect(detail.deadTuples).toEqual([
      { table: "Notification", live: 800, dead: 200, deadPercent: 20, lastAutovacuum: new Date("2026-12-08T09:00:00Z") },
    ]);
    expect(detail.blocked).toEqual([{ pid: 4242, blockedBy: [17], seconds: 12 }]);
    expect(detail.longTransactions[0]?.pid).toBe(17);
  });

  it("reads the slowest statements from the extension's own schema, redacted and capped", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: "public" }]);
    db.$queryRawUnsafe.mockResolvedValue([
      { query: "SELECT *\n  FROM \"User\" WHERE password = 'hunter22'", calls: 40, totalMs: 1234.6, meanMs: 30.8649, rows: 40 },
    ]);

    const result = await loadPostgresDetail();
    if (!result.ok) throw new Error(result.reason);

    expect(String(db.$queryRawUnsafe.mock.calls[0]?.[0])).toContain('FROM "public".pg_stat_statements');
    expect(result.detail.statements).toEqual({
      ok: true,
      schema: "public",
      rows: [{ query: `SELECT * FROM "User" WHERE password = '[redacted]'`, calls: 40, totalMs: 1235, meanMs: 30.86, rows: 40 }],
    });
  });

  it("falls back to the pre-13 column names", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: "public" }]);
    db.$queryRawUnsafe
      .mockRejectedValueOnce(Object.assign(new Error("column does not exist"), { code: "42703" }))
      .mockResolvedValueOnce([]);

    const result = await loadPostgresDetail();
    if (!result.ok) throw new Error(result.reason);
    expect(String(db.$queryRawUnsafe.mock.calls[1]?.[0])).toContain("ORDER BY total_time DESC");
    expect(result.detail.statements).toEqual({ ok: true, schema: "public", rows: [] });
  });

  it("reads Postgres's code from Prisma's P2010 wrapper, which is how a raw query fails", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: "public" }]);
    const raw = (sqlState: string) =>
      Object.assign(new Error("Raw query failed."), { code: "P2010", meta: { code: sqlState, message: "x" } });
    db.$queryRawUnsafe.mockRejectedValueOnce(raw("42703")).mockResolvedValueOnce([]);

    const fallback = await loadPostgresDetail();
    if (!fallback.ok) throw new Error(fallback.reason);
    expect(String(db.$queryRawUnsafe.mock.calls[1]?.[0])).toContain("ORDER BY total_time DESC");
    expect(fallback.detail.statements).toEqual({ ok: true, schema: "public", rows: [] });

    db.$queryRawUnsafe.mockRejectedValueOnce(raw("55000"));
    const notPreloaded = await loadPostgresDetail();
    if (!notPreloaded.ok) throw new Error(notPreloaded.reason);
    expect(notPreloaded.detail.statements).toEqual({
      ok: false,
      reason: "The extension is installed but the library is not preloaded, so it has nothing to report.",
      howTo: PG_STAT_STATEMENTS_HOW_TO,
    });
  });

  it("answers a missing preload with the how-to rather than an error", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: "public" }]);
    db.$queryRawUnsafe.mockRejectedValue(Object.assign(new Error("must be loaded via shared_preload_libraries"), { code: "55000" }));

    const result = await loadPostgresDetail();
    if (!result.ok) throw new Error(result.reason);
    expect(result.detail.statements).toMatchObject({ ok: false, howTo: PG_STAT_STATEMENTS_HOW_TO });
  });

  it("refuses to splice an unexpected schema name into SQL", async () => {
    db.$queryRaw.mockResolvedValue([{ ...BASE, statementsSchema: 'x"; DROP TABLE "User' }]);
    const result = await loadPostgresDetail();
    if (!result.ok) throw new Error(result.reason);
    expect(result.detail.statements.ok).toBe(false);
    expect(db.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("degrades to a sentence when the statistics query fails", async () => {
    db.$queryRaw.mockRejectedValue(new Error("permission denied for view pg_locks"));
    const result = await loadPostgresDetail();
    expect(result).toEqual({
      ok: false,
      reason: "Postgres detail could not be read: permission denied for view pg_locks",
    });
  });
});

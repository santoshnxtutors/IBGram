import { beforeEach, describe, expect, it, vi } from "vitest";

/** A table with `rows` ids past retention, deleted as the sweep asks. */
function table() {
  const state = { rows: 0 };
  const model = {
    state,
    count: vi.fn(async () => state.rows),
    deleteMany: vi.fn(async ({ where }: { where: { id?: { in: string[] } } }) => {
      const count = where.id ? where.id.in.length : state.rows;
      state.rows -= count;
      return { count };
    }),
    findMany: vi.fn(async ({ take }: { take: number }) =>
      Array.from({ length: Math.min(take, state.rows) }, (_, index) => ({ id: `id-${index}` })),
    ),
  };
  return model;
}

const db = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof table>>);
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

import { RETENTION_CHUNK, RETENTION_HOUR_UTC, sweepRetention } from "../retention";

const MODELS = [
  "activityLog",
  "loginAttempt",
  "automationRun",
  "accessLog",
  "session",
  "refreshToken",
  "passwordResetToken",
  "exportRequest",
  "searchLog",
  "eventLog",
  "outboundMessage",
];

const IN_WINDOW = new Date(Date.UTC(2026, 11, 8, RETENTION_HOUR_UTC, 10));
const OUT_OF_WINDOW = new Date(Date.UTC(2026, 11, 8, RETENTION_HOUR_UTC - 3, 10));

beforeEach(() => {
  for (const name of MODELS) db[name] = table();
});

describe("sweepRetention", () => {
  it("does nothing outside its nightly hour", async () => {
    db.activityLog!.state.rows = 10;
    const result = await sweepRetention(OUT_OF_WINDOW);
    expect(result.skipped).toMatch(/UTC/);
    expect(db.activityLog!.findMany).not.toHaveBeenCalled();
  });

  it("deletes in chunks by id, re-applying the policy's where on the delete", async () => {
    db.activityLog!.state.rows = 2 * RETENTION_CHUNK + 500;

    const result = await sweepRetention(IN_WINDOW);

    expect(result.deleted.activityLog).toBe(2 * RETENTION_CHUNK + 500);
    expect(db.activityLog!.findMany).toHaveBeenCalledTimes(3);
    const cutoff = new Date(IN_WINDOW.getTime() - 180 * 86_400_000);
    expect(db.activityLog!.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      take: RETENTION_CHUNK,
    });
    const deleteWhere = db.activityLog!.deleteMany.mock.calls[0]![0].where as Record<string, unknown>;
    expect(deleteWhere.createdAt).toEqual({ lt: cutoff });
    expect((deleteWhere.id as { in: string[] }).in).toHaveLength(RETENTION_CHUNK);
    expect(result.remaining).toEqual([]);
  });

  it("stops a category after its chunk budget and says it has more", async () => {
    db.searchLog!.state.rows = 10 * RETENTION_CHUNK;
    const result = await sweepRetention(IN_WINDOW);
    expect(result.deleted.searchLog).toBe(5 * RETENTION_CHUNK);
    expect(result.remaining).toEqual(["searchLog"]);
  });

  it("keeps the event types that are read back as state, and a rule's sends", async () => {
    db.eventLog!.state.rows = 1;
    db.outboundMessage!.state.rows = 1;
    await sweepRetention(IN_WINDOW);

    const eventWhere = db.eventLog!.findMany.mock.calls[0]![0].where as Record<string, unknown>;
    expect(eventWhere.NOT).toEqual([{ type: { startsWith: "homework." } }, { type: { startsWith: "message." } }]);
    const outboundWhere = db.outboundMessage!.findMany.mock.calls[0]![0].where as Record<string, unknown>;
    expect(outboundWhere.ruleId).toBeNull();
  });

  it("never throws: one failing category is an error line and the rest still run", async () => {
    db.activityLog!.findMany.mockRejectedValue(new Error("statement timeout"));
    db.session!.state.rows = 3;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sweepRetention(IN_WINDOW);

    expect(result.errors).toEqual(["activityLog: statement timeout"]);
    expect(result.deleted.expiredSessions).toBe(3);
    spy.mockRestore();
  });

  it("runs outside the window when forced from the console", async () => {
    db.loginAttempt!.state.rows = 2;
    const result = await sweepRetention(OUT_OF_WINDOW, { force: true });
    expect(result.deleted.loginAttempts).toBe(2);
  });
});

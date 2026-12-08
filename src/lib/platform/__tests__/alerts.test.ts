import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  platformAlert: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  integrationEvent: { groupBy: vi.fn() },
  outboundMessage: { count: vi.fn() },
  staffMember: { findMany: vi.fn() },
}));
const loaders = vi.hoisted(() => ({
  loadPostgres: vi.fn(),
  loadProcesses: vi.fn(),
  loadWebTraffic: vi.fn(),
  loadEmailHealth: vi.fn(),
  loadDisk: vi.fn(),
  loadCertificates: vi.fn(),
  loadDeploys: vi.fn(),
}));
const dispatchEvent = vi.hoisted(() => vi.fn());
const raiseNotification = vi.hoisted(() => vi.fn());
const tableReady = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/app/admin/_lib/platform-admin", () => loaders);
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent }));
vi.mock("@/lib/notify", () => ({ raiseNotification }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady }));

import { isAppProcess, sweepPlatformAlerts } from "../alerts";

const NOW = new Date("2026-12-08T10:00:00Z");
const down = { ok: false, reason: "Agent not reachable." };

function healthyBox() {
  loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 30, maxConnections: 100 } });
  loaders.loadProcesses.mockResolvedValue(down);
  loaders.loadWebTraffic.mockResolvedValue(down);
  loaders.loadEmailHealth.mockResolvedValue({ ok: true, email: { sent: 100, bounced: 0, complained: 0 } });
  loaders.loadDisk.mockResolvedValue(down);
  loaders.loadCertificates.mockResolvedValue(down);
  loaders.loadDeploys.mockResolvedValue(down);
  db.integrationEvent.groupBy.mockResolvedValue([]);
  db.outboundMessage.count.mockResolvedValue(0);
}

beforeEach(() => {
  vi.clearAllMocks();
  tableReady.mockResolvedValue(true);
  healthyBox();
  db.platformAlert.findMany.mockResolvedValue([]);
  db.platformAlert.findFirst.mockResolvedValue(null);
  db.platformAlert.create.mockResolvedValue({ id: "alert-1" });
  db.platformAlert.update.mockResolvedValue({ id: "x" });
  db.staffMember.findMany.mockResolvedValue([{ id: "owner-1" }]);
  dispatchEvent.mockResolvedValue({ rules: 0 });
  raiseNotification.mockResolvedValue({ created: 1, duplicates: 0, error: null });
});

describe("sweepPlatformAlerts", () => {
  it("does nothing before migration 090, and says so", async () => {
    tableReady.mockResolvedValue(false);
    const result = await sweepPlatformAlerts(NOW);
    expect(result.skipped).toMatch(/migration 090/);
    expect(loaders.loadPostgres).not.toHaveBeenCalled();
    expect(db.platformAlert.findMany).not.toHaveBeenCalled();
  });

  it("opens a new alert and announces it on the spine and to every owner", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 92, maxConnections: 100 } });

    const result = await sweepPlatformAlerts(NOW);

    expect(result.opened).toBe(1);
    expect(db.platformAlert.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "pg_connections", openKey: "pg_connections:", severity: "critical" }),
      }),
    );
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "db.connections_high", subjectType: "PlatformAlert", subjectId: "alert-1" }),
    );
    expect(raiseNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "db.connections_high", priority: "urgent", subjectId: "alert-1" }),
      ["owner-1"],
    );
  });

  it("routes an alert with no dedicated event through platform.alert", async () => {
    loaders.loadDisk.mockResolvedValue({ ok: true, disk: { mount: "/", usedPercent: 90, totalBytes: 1, usedBytes: 1 } });
    await sweepPlatformAlerts(NOW);
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "platform.alert" }));
    expect(raiseNotification).toHaveBeenCalledWith(expect.objectContaining({ priority: "normal" }), ["owner-1"]);
  });

  it("refreshes an alert that is still open instead of opening another, and does not re-announce it", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 85, maxConnections: 100 } });
    db.platformAlert.findMany.mockResolvedValue([{ id: "open-1", kind: "pg_connections", openKey: "pg_connections:" }]);

    const result = await sweepPlatformAlerts(NOW);

    expect(result).toMatchObject({ opened: 0, updated: 1, resolved: 0 });
    expect(db.platformAlert.create).not.toHaveBeenCalled();
    expect(db.platformAlert.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "open-1" }, data: expect.objectContaining({ lastSeenAt: NOW }) }),
    );
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("tells the owners again, once, when an open warning turns critical", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 95, maxConnections: 100 } });
    const open = { id: "open-1", kind: "pg_connections", openKey: "pg_connections:", severity: "warn", meta: {} };
    db.platformAlert.findMany.mockResolvedValue([open]);

    await sweepPlatformAlerts(NOW);

    expect(raiseNotification).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "urgent", subjectId: "open-1:critical" }),
      ["owner-1"],
    );
    expect(db.platformAlert.update.mock.calls[0]![0].data.meta).toMatchObject({ escalated: true });

    // Dipped back to warn and rose again: the flag keeps it quiet.
    raiseNotification.mockClear();
    db.platformAlert.findMany.mockResolvedValue([{ ...open, meta: { escalated: true } }]);
    await sweepPlatformAlerts(NOW);
    expect(raiseNotification).not.toHaveBeenCalled();
  });

  it("keeps counting a failed webhook nobody has replayed, however old", async () => {
    await sweepPlatformAlerts(NOW);
    expect(db.integrationEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          direction: "in",
          status: "failed",
          OR: [{ replayCount: 0 }, { createdAt: { gte: new Date(NOW.getTime() - 24 * 3_600_000) } }],
        },
      }),
    );
  });

  it("resolves an alert whose check now passes, and leaves one it could not check open", async () => {
    db.platformAlert.findMany.mockResolvedValue([
      { id: "pg", kind: "pg_connections", openKey: "pg_connections:" },
      { id: "disk", kind: "disk_full", openKey: "disk_full:/" },
    ]);

    const result = await sweepPlatformAlerts(NOW);

    expect(result.resolved).toBe(1);
    expect(db.platformAlert.update).toHaveBeenCalledTimes(1);
    expect(db.platformAlert.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "pg" }, data: { resolvedAt: NOW, openKey: null } }),
    );
    expect(result.unreadable).toContain("disk_full");
  });

  it("treats a lost race on the unique open key as already open", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 95, maxConnections: 100 } });
    db.platformAlert.create.mockRejectedValue(Object.assign(new Error("Unique constraint"), { code: "P2002" }));

    const result = await sweepPlatformAlerts(NOW);

    expect(result.opened).toBe(0);
    expect(result.errors).toEqual([]);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("never throws: one bad row is an error line and the rest still run", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 95, maxConnections: 100 } });
    db.integrationEvent.groupBy.mockResolvedValue([{ source: "razorpay", _count: { _all: 1 } }]);
    db.platformAlert.create
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce({ id: "alert-2" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sweepPlatformAlerts(NOW);

    expect(result.opened).toBe(1);
    expect(result.errors).toEqual(["pg_connections:: connection reset"]);
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "webhook.failed", subjectId: "alert-2" }));
    spy.mockRestore();
  });

  it("records a condition that clears and returns within a day, without paging the owners again", async () => {
    loaders.loadPostgres.mockResolvedValue({ ok: true, stats: { serverTotal: 85, maxConnections: 100 } });
    db.platformAlert.findFirst.mockResolvedValue({ id: "resolved-an-hour-ago" });

    const result = await sweepPlatformAlerts(NOW);

    expect(result.opened).toBe(1);
    expect(db.platformAlert.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: "pg_connections",
          key: "",
          id: { not: "alert-1" },
          createdAt: { gte: new Date(NOW.getTime() - 24 * 3_600_000) },
        }),
      }),
    );
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(raiseNotification).not.toHaveBeenCalled();
  });

  it("judges restart loops on the app processes only, never the tick's own cron one-shot", async () => {
    const saved = process.env.PLATFORM_PM2_APPS;
    delete process.env.PLATFORM_PM2_APPS;
    const looping = { looping: true, restarts: 40, unstableRestarts: 0 };
    loaders.loadProcesses.mockResolvedValue({
      ok: true,
      processes: [
        { name: "ibgram-tick", ...looping },
        { name: "pm2-logrotate", ...looping },
        { name: "ibgram-nextjs-2", ...looping },
      ],
    });

    try {
      await sweepPlatformAlerts(NOW);
    } finally {
      if (saved === undefined) delete process.env.PLATFORM_PM2_APPS;
      else process.env.PLATFORM_PM2_APPS = saved;
    }

    expect(db.platformAlert.create).toHaveBeenCalledTimes(1);
    expect(db.platformAlert.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ openKey: "pm2_restart_loop:ibgram-nextjs-2" }) }),
    );
    expect(isAppProcess("ibgram-backend-standby", ["ibgram-nextjs", "ibgram-backend"])).toBe(true);
    expect(isAppProcess("ibgram-tick", ["ibgram-nextjs", "ibgram-backend"])).toBe(false);
    expect(isAppProcess(null, ["ibgram-nextjs"])).toBe(false);
  });

  it("counts only in-flight email as stuck, not mail the hourly cap is holding", async () => {
    await sweepPlatformAlerts(NOW);
    expect(db.outboundMessage.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ channel: "email", status: "queued", error: null }),
    });
  });

  it("survives the database going away entirely", async () => {
    db.platformAlert.findMany.mockRejectedValue(new Error("pool exhausted"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sweepPlatformAlerts(NOW)).resolves.toMatchObject({ errors: ["pool exhausted"] });
    spy.mockRestore();
  });
});

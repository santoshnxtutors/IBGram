import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ platformJob: { findUnique: vi.fn(), upsert: vi.fn() } }));
const tableReady = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady }));

import { jobDefinition, nextTickAt, PLATFORM_JOBS, recordJobRun, summariseResult } from "../jobs";

beforeEach(() => {
  vi.clearAllMocks();
  tableReady.mockResolvedValue(true);
  db.platformJob.findUnique.mockResolvedValue(null);
  db.platformJob.upsert.mockResolvedValue({ key: "x" });
});

describe("recordJobRun", () => {
  it("before migration 091 just runs the job", async () => {
    tableReady.mockResolvedValue(false);
    await expect(recordJobRun("demo-reminders", async () => 7)).resolves.toBe(7);
    expect(db.platformJob.upsert).not.toHaveBeenCalled();
  });

  it("records a successful run with its duration and a summary, and returns the result", async () => {
    const result = { scanned: 3, sent: [{ id: "a" }, { id: "b" }] };
    await expect(recordJobRun("demo-reminders", async () => result)).resolves.toBe(result);

    const call = db.platformJob.upsert.mock.calls[0]![0];
    expect(call.where).toEqual({ key: "demo-reminders" });
    expect(call.create).toMatchObject({ key: "demo-reminders", lastStatus: "ok", runCount: 1, failCount: 0, lastError: null });
    expect(call.create.lastSummary).toBe('{"scanned":3,"sent":2}');
    expect(call.create.lastDurationMs).toBeGreaterThanOrEqual(0);
    expect(call.update).toMatchObject({ runCount: { increment: 1 }, lastStatus: "ok" });
    expect(call.update.failCount).toBeUndefined();
  });

  it("records a failure, counts it, and rethrows the job's own error", async () => {
    await expect(
      recordJobRun("class-reminders", async () => {
        throw new Error("SES throttled");
      }),
    ).rejects.toThrow("SES throttled");
    const call = db.platformJob.upsert.mock.calls[0]![0];
    expect(call.update).toMatchObject({ lastStatus: "failed", lastError: "SES throttled", failCount: { increment: 1 } });
  });

  it("skips a paused pausable job without running it", async () => {
    db.platformJob.findUnique.mockResolvedValue({ paused: true });
    const job = vi.fn(async () => 1);
    await expect(recordJobRun("demo-reminders", job)).resolves.toBeNull();
    expect(job).not.toHaveBeenCalled();
    expect(db.platformJob.upsert).not.toHaveBeenCalled();
  });

  it("ignores a pause flag on a job that may not be paused", async () => {
    db.platformJob.findUnique.mockResolvedValue({ paused: true });
    await expect(recordJobRun("account-deletions", async () => "erased")).resolves.toBe("erased");
    expect(db.platformJob.findUnique).not.toHaveBeenCalled();
  });

  it("never lets its own bookkeeping fail the job", async () => {
    db.platformJob.findUnique.mockRejectedValue(new Error("pool exhausted"));
    db.platformJob.upsert.mockRejectedValue(new Error("pool exhausted"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordJobRun("demo-reminders", async () => "done")).resolves.toBe("done");
    spy.mockRestore();
  });
});

describe("the registry", () => {
  it("never offers to pause or run early the jobs that enforce a deadline or close a resource", () => {
    expect(jobDefinition("account-deletions")).toMatchObject({ pausable: false, run: null });
    expect(jobDefinition("studio-rooms")?.pausable).toBe(false);
    expect(jobDefinition("platform-alerts")?.pausable).toBe(false);
    expect(jobDefinition("nope")).toBeNull();
    expect(new Set(PLATFORM_JOBS.map((job) => job.key)).size).toBe(PLATFORM_JOBS.length);
  });

  it("puts the next run on the next five-minute mark", () => {
    expect(nextTickAt(new Date("2026-12-08T10:02:30Z")).toISOString()).toBe("2026-12-08T10:05:00.000Z");
    expect(nextTickAt(new Date("2026-12-08T10:05:00Z")).toISOString()).toBe("2026-12-08T10:10:00.000Z");
  });

  it("summarises results briefly", () => {
    expect(summariseResult(3)).toBe("3");
    expect(summariseResult(undefined)).toBeNull();
    expect(summariseResult({ list: [1, 2, 3] })).toBe('{"list":3}');
    expect(summariseResult({ text: "x".repeat(400) })?.length).toBe(300);
  });
});

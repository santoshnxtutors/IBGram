import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({}));
const tableReady = vi.hoisted(() => vi.fn());
const requireConfirmed = vi.hoisted(() => vi.fn());
const mutateAs = vi.hoisted(() => vi.fn());
const recordJobRun = vi.hoisted(() => vi.fn());
const tx = vi.hoisted(() => ({ platformJob: { findUnique: vi.fn(), upsert: vi.fn() } }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady }));
vi.mock("../../_lib/access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  requireConfirmed,
}));
vi.mock("../../_lib/audit", () => ({ mutateAs }));
vi.mock("@/lib/platform/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/jobs")>()),
  recordJobRun,
}));

import { runJobNowAction, setJobPausedAction } from "../actions";

const OWNER = { userId: "user-1", staffId: "staff-1" };
const REASON = "SES is throttling us, hold reminders";

beforeEach(() => {
  vi.clearAllMocks();
  tableReady.mockResolvedValue(true);
  requireConfirmed.mockResolvedValue(OWNER);
  tx.platformJob.findUnique.mockResolvedValue(null);
  tx.platformJob.upsert.mockResolvedValue({ key: "demo-reminders" });
  mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (client: unknown) => Promise<unknown> }) => input.run(tx));
});

describe("setJobPausedAction", () => {
  it("pauses a pausable job, as the owner, with the reason on the audit row", async () => {
    const result = await setJobPausedAction({ key: "demo-reminders", paused: true, reason: REASON });

    expect(result).toEqual({ ok: true, message: expect.stringContaining("is paused") });
    expect(requireConfirmed).toHaveBeenCalledWith("platform.view", REASON);
    expect(mutateAs).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ action: "platform.job.pause", entityType: "PlatformJob", entityId: "demo-reminders", reason: REASON }),
    );
    expect(tx.platformJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "demo-reminders" },
        update: expect.objectContaining({ paused: true, pausedById: "user-1" }),
      }),
    );
  });

  it("refuses a job that may not be paused, before any gate or write", async () => {
    const result = await setJobPausedAction({ key: "account-deletions", paused: true, reason: REASON });
    expect(result.ok).toBe(false);
    expect(requireConfirmed).not.toHaveBeenCalled();
    expect(mutateAs).not.toHaveBeenCalled();
  });

  it("refuses an unknown job and a short reason with a sentence", async () => {
    expect(await setJobPausedAction({ key: "rm -rf", paused: true, reason: REASON })).toEqual({
      ok: false,
      error: "That job does not exist.",
    });
    expect(await setJobPausedAction({ key: "demo-reminders", paused: true, reason: "x" })).toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters.",
    });
  });

  it("changes nothing before migration 091", async () => {
    tableReady.mockResolvedValue(false);
    const result = await setJobPausedAction({ key: "demo-reminders", paused: true, reason: REASON });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("migration 091") });
    expect(mutateAs).not.toHaveBeenCalled();
  });
});

describe("runJobNowAction", () => {
  it("audits, then runs the job through the recorder", async () => {
    recordJobRun.mockResolvedValue({ scanned: 4, sent: [] });
    const result = await runJobNowAction({ key: "demo-reminders", reason: REASON });

    expect(mutateAs).toHaveBeenCalledWith(OWNER, expect.objectContaining({ action: "platform.job.run", entityId: "demo-reminders" }));
    expect(recordJobRun).toHaveBeenCalledWith("demo-reminders", expect.any(Function));
    expect(result).toEqual({ ok: true, message: 'Demo reminders ran: {"scanned":4,"sent":0}' });
  });

  it("refuses a job that only runs on its clock", async () => {
    const result = await runJobNowAction({ key: "account-deletions", reason: REASON });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("only runs on its clock") });
    expect(recordJobRun).not.toHaveBeenCalled();
  });

  it("reports a paused job and a failing job as sentences", async () => {
    recordJobRun.mockResolvedValueOnce(null);
    expect(await runJobNowAction({ key: "demo-reminders", reason: REASON })).toEqual({
      ok: false,
      error: "Demo reminders is paused, so it did not run. Resume it first.",
    });

    recordJobRun.mockRejectedValueOnce(new Error("timeout"));
    expect(await runJobNowAction({ key: "demo-reminders", reason: REASON })).toEqual({
      ok: false,
      error: "Demo reminders failed: timeout. The failure is recorded on the job.",
    });
  });
});

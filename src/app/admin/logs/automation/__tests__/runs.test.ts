import { beforeEach, describe, expect, it, vi } from "vitest";

import { ACTED, runFilter } from "../runs";

const findMany = vi.hoisted(() => vi.fn());
const requireConfirmed = vi.hoisted(() => vi.fn());
const recordExport = vi.hoisted(() => vi.fn());
const toCsv = vi.hoisted(() => vi.fn((rows: unknown[]) => `rows:${rows.length}`));

vi.mock("@/lib/db", () => ({ prisma: { automationRun: { findMany } } }));
vi.mock("../../../_lib/access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {
    reason = "no-capability";
  },
  requireConfirmed,
}));
vi.mock("../../../_lib/audit", () => ({
  AuditRequiredError: class AuditRequiredError extends Error {},
  EXPORT_APPROVAL_THRESHOLD: 500,
  recordExport,
}));
vi.mock("../../../_lib/export", () => ({ toCsv }));

import { exportAutomationRunsAction } from "../actions";

const AT = new Date("2026-12-01T10:00:00.000Z");
const REASON = "Explaining Tuesday's misfire";

describe("runFilter", () => {
  it("defaults to the runs that acted, either mode", () => {
    expect(runFilter(undefined, undefined)).toEqual({
      statusKey: "acted",
      dryKey: "all",
      where: { status: { in: ACTED } },
    });
    expect(runFilter(["failed"], "maybe").statusKey).toBe("acted");
  });

  it("narrows to one status, all statuses, and a mode", () => {
    expect(runFilter("failed", "yes").where).toEqual({ status: { in: ["failed"] }, dryRun: true });
    expect(runFilter("all", "no").where).toEqual({ dryRun: false });
  });

  it("pages back by startedAt, then id", () => {
    expect(runFilter("all", "all", { at: AT, id: "run-9" }).where).toEqual({
      startedAt: { lte: AT },
      NOT: { startedAt: AT, id: { gte: "run-9" } },
    });
  });
});

describe("exportAutomationRunsAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireConfirmed.mockResolvedValue({ capabilities: new Set(["logs.view", "data.export"]) });
    findMany.mockResolvedValue([
      {
        status: "failed",
        error: "SES throttled",
        dryRun: false,
        hop: 0,
        subjectType: "Lead",
        subjectId: "lead_1",
        startedAt: AT,
        finishedAt: new Date(AT.getTime() + 1500),
        rule: { name: "Nudge idle leads" },
      },
    ]);
  });

  it("exports the on-screen filter, capped below sign-off, and records it first", async () => {
    const result = await exportAutomationRunsAction({ status: "failed", dry: "no", reason: REASON });

    expect(requireConfirmed).toHaveBeenCalledWith("data.export", REASON);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: { in: ["failed"] }, dryRun: false }, take: 500 }),
    );
    expect(recordExport).toHaveBeenCalledWith({
      surface: "logs:automation",
      rowCount: 1,
      containsPii: false,
      filters: { status: "failed", dry: "no" },
    });
    expect(toCsv.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ rule: "Nudge idle leads", mode: "live", tookMs: 1500, error: "SES throttled" }),
    ]);
    expect(result).toMatchObject({ ok: true, immediate: true, rowCount: 1, csv: "rows:1" });
  });

  it("is not a side door: no logs.view reads as not found, and nothing is exported", async () => {
    requireConfirmed.mockResolvedValue({ capabilities: new Set(["data.export"]) });
    expect(await exportAutomationRunsAction({ status: "acted", dry: "all", reason: REASON })).toEqual({
      error: "Not found.",
    });
    expect(findMany).not.toHaveBeenCalled();
    expect(recordExport).not.toHaveBeenCalled();
  });

  it("refuses a short reason with a sentence", async () => {
    expect(await exportAutomationRunsAction({ status: "acted", dry: "all", reason: "x" })).toEqual({
      error: "Write a reason of at least 8 characters.",
    });
  });
});

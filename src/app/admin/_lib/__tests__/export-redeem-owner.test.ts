import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An approved export is redeemable by the person who asked for it, and nobody
 * else. `logs.view` (a lead baseline) shows other people's requests in the
 * list; it used to let a lead with `data.export` claim them too, taking data
 * approved for someone else's purpose and leaving them "already downloaded".
 */

const mutateAs = vi.hoisted(() => vi.fn());
const findUnique = vi.hoisted(() => vi.fn());

vi.mock("../access", () => ({
  getStaffContext: vi.fn(async () => ({
    staffId: "staff-lead",
    level: "lead",
    capabilities: new Set(["data.export", "logs.view"]),
  })),
  requireConfirmed: vi.fn(),
  isMissingTableError: () => false,
}));
vi.mock("../audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: () => true,
  mutateAs,
  recordExport: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { exportRequest: { findUnique } } }));

const { fulfilExportRequest } = await import("../export");
const { fulfilLogExport } = await import("../logs-admin");

const NOW = new Date("2026-11-09T00:00:00.000Z");
const someoneElses = (surface: string) => ({
  id: "req-1",
  staffId: "staff-requester",
  surface,
  filters: [],
  columns: ["id", "email"],
  rowCount: 12,
  containsPii: true,
  format: "csv",
  reason: "Finance asked for the March leads list.",
  status: "approved",
  decidedById: "staff-owner",
  expiresAt: new Date("2026-12-01T00:00:00.000Z"),
});

beforeEach(() => {
  mutateAs.mockReset();
  findUnique.mockReset();
});

describe("redeeming another staff member's approved export", () => {
  it("answers 404 on the data path, even with data.export and logs.view", async () => {
    findUnique.mockResolvedValue(someoneElses("leads"));

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result).toMatchObject({ ok: false, httpStatus: 404 });
    expect(mutateAs).not.toHaveBeenCalled();
  });

  it("answers not found on the logs path too", async () => {
    findUnique.mockResolvedValue(someoneElses("logs:audit"));

    expect(await fulfilLogExport({ id: "req-1", now: NOW })).toEqual({ ok: false, error: "Not found." });
    expect(mutateAs).not.toHaveBeenCalled();
  });
});

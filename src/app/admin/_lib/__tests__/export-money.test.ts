import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Money in exports. The file is the widest door out of the console, so the
 * finance rule holds there as on every page: a tutor's rate needs
 * `money.rates`, the payments table needs `money.view` as a whole, and a money
 * column someone may not see is not in the file at all — not blanked, not
 * masked, not selected.
 */

const h = vi.hoisted(() => ({
  ctx: null as { staffId: string; scopes: never[]; capabilities: Set<string> } | null,
  tutorCount: vi.fn(),
  tutorFindMany: vi.fn(),
  paymentCount: vi.fn(),
  paymentFindMany: vi.fn(),
  requestFindUnique: vi.fn(),
  mutateAs: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { count: h.tutorCount, findMany: h.tutorFindMany },
    payment: { count: h.paymentCount, findMany: h.paymentFindMany },
    exportRequest: { findUnique: h.requestFindUnique },
  },
}));
vi.mock("../access", () => ({
  getStaffContext: vi.fn(async () => h.ctx),
  requireConfirmed: vi.fn(async () => h.ctx),
  requireCapabilityForApi: vi.fn(async () => h.ctx),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("../audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: () => false,
  mutateAs: h.mutateAs,
  recordExport: vi.fn(),
}));

const { countExportRows, fetchExportRows, fulfilExportRequest, mayExport, requestExport } = await import("../export");
const { GET } = await import("../../api/export/route");

const REASON = "Monthly board pack for the finance team.";

function viewer(...capabilities: string[]) {
  h.ctx = { staffId: "staff-1", scopes: [], capabilities: new Set(["data.export", ...capabilities]) };
  return h.ctx;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorCount.mockResolvedValue(3);
  h.tutorFindMany.mockResolvedValue([]);
  h.paymentCount.mockResolvedValue(2);
  h.paymentFindMany.mockResolvedValue([{ id: "pay-1", status: "paid", amount: "12000.00" }]);
});

describe("a tutor's hourly rate", () => {
  it("is not selected for an exporter without money.rates, even when asked for by name", async () => {
    viewer();
    const all = await fetchExportRows({ surface: "tutors" });
    expect(h.tutorFindMany.mock.calls[0]![0].select).not.toHaveProperty("hourlyRate");
    expect(all.columns.map((column) => column.key)).not.toContain("hourlyRate");

    await fetchExportRows({ surface: "tutors", columns: ["id", "hourlyRate"] });
    expect(h.tutorFindMany.mock.calls[1]![0].select).toEqual({ id: true });
  });

  it("is in the file for an exporter holding money.rates", async () => {
    viewer("money.rates");
    await fetchExportRows({ surface: "tutors", columns: ["id", "hourlyRate"] });
    expect(h.tutorFindMany.mock.calls[0]![0].select).toEqual({ id: true, hourlyRate: true });
  });

  it("needs money.rates itself: money.view with rates blocked does not open it", async () => {
    viewer("money.view");
    await fetchExportRows({ surface: "tutors", columns: ["id", "hourlyRate"] });
    expect(h.tutorFindMany.mock.calls[0]![0].select).toEqual({ id: true });
  });
});

describe("the payments table", () => {
  it("is not exportable at all without money.view", async () => {
    viewer("money.rates");
    expect(mayExport("payments", h.ctx)).toBe(false);
    expect(await countExportRows("payments")).toBe(0);
    expect(await fetchExportRows({ surface: "payments" })).toEqual({ rows: [], columns: [], truncated: false });
    expect(h.paymentCount).not.toHaveBeenCalled();
    expect(h.paymentFindMany).not.toHaveBeenCalled();
  });

  it("is refused as if it did not exist when requested", async () => {
    viewer();
    const result = await requestExport({ surface: "payments", reason: REASON });
    expect(result).toEqual({ ok: false, error: "That export surface does not exist." });
    expect(h.paymentCount).not.toHaveBeenCalled();
  });

  it("cannot be redeemed through an older approval once money.view is gone", async () => {
    viewer();
    h.requestFindUnique.mockResolvedValue({
      id: "req-1",
      staffId: "staff-1",
      status: "approved",
      surface: "payments",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const result = await fulfilExportRequest({ id: "req-1" });
    expect(result).toMatchObject({ ok: false, httpStatus: 404 });
    // Nothing claimed: the approval is still there if access comes back.
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("exports with its amounts for money.view", async () => {
    viewer("money.view");
    expect(mayExport("payments", h.ctx)).toBe(true);
    await fetchExportRows({ surface: "payments" });
    expect(h.paymentFindMany.mock.calls[0]![0].select).toMatchObject({ amount: true, gatewayPaymentId: true });
  });

  // A filter on a hidden amount leaks it through the row count as surely as the column would.
  it("counts by an amount filter only for money.view", async () => {
    viewer();
    expect(await countExportRows("payments", "amount:gt:10000")).toBe(0);
    expect(h.paymentCount).not.toHaveBeenCalled();

    viewer("money.view");
    await countExportRows("payments", "amount:gt:10000");
    expect(JSON.stringify(h.paymentCount.mock.calls[0]![0].where)).toContain('"amount":{"gt":10000}');
  });
});

describe("GET /admin/api/export", () => {
  const get = () =>
    GET(
      new NextRequest("http://localhost/admin/api/export/?surface=payments", {
        headers: { "x-export-reason": REASON },
      }),
    );

  it("answers 404 for payments without money.view, before reading a row", async () => {
    viewer();
    const res = await get();
    expect(res.status).toBe(404);
    expect(h.paymentFindMany).not.toHaveBeenCalled();
  });

  it("streams the file, amounts included, for money.view", async () => {
    viewer("money.view");
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Amount");
    expect(body).toContain("12000.00");
  });
});

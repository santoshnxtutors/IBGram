import { beforeEach, describe, expect, it, vi } from "vitest";

/** Paging back past LOG_ROW_CAP, and the reveal log as a registry surface. */

type Rec = Record<string, unknown>;

const state = vi.hoisted(() => ({ audit: [] as Rec[], reveals: [] as Rec[] }));

function delegate(rows: () => Rec[]) {
  return {
    findMany: vi.fn(async (args: { take?: number }) => rows().slice(0, args.take ?? 200)),
    count: vi.fn(async () => rows().length),
  };
}

const prisma = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof delegate> | Rec>);
vi.mock("@/lib/db", () => ({ prisma, default: prisma }));
vi.mock("../access", () => ({
  getStaffContext: vi.fn(),
  isMissingTableError: () => false,
  requireConfirmed: vi.fn(),
}));
vi.mock("../audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: vi.fn(),
  mutateAs: vi.fn(),
  recordExport: vi.fn(),
}));
vi.mock("../export", () => ({ EXPORT_REQUEST_TTL_DAYS: 7, toCsv: vi.fn() }));

import { loadLogSurface, logCursorToken, parseLogCursor, parseLogFilters } from "../logs-admin";

const AT = new Date("2026-12-01T10:00:00.000Z");
const FILTERS = { window: "30", days: 30, q: "", kind: "" };

function auditRow(index: number): Rec {
  return {
    id: `audit-${String(index).padStart(3, "0")}`,
    action: "payment.refund",
    entityType: "Payment",
    entityId: "pay-1",
    ipAddress: null,
    createdAt: AT,
    actor: null,
  };
}

beforeEach(() => {
  state.audit = [];
  state.reveals = [];
  prisma.auditLog = delegate(() => state.audit);
  prisma.revealLog = delegate(() => state.reveals);
  prisma.staffMember = { findMany: vi.fn(async () => []) };
  prisma.user = { findMany: vi.fn(async () => []) };
});

describe("the cursor token", () => {
  it("round-trips createdAt and id, and refuses anything else", () => {
    const token = logCursorToken({ at: AT, id: "clx9abc_1-2" });
    expect(token).toBe("2026-12-01T10:00:00.000Z~clx9abc_1-2");
    expect(parseLogCursor(token)).toEqual({ at: AT, id: "clx9abc_1-2" });
    expect(parseLogCursor("2026-12-01~x")).toBeUndefined();
    expect(parseLogCursor("2026-12-01T10:00:00.000Z~id;drop")).toBeUndefined();
    expect(parseLogCursor("")).toBeUndefined();
  });

  it("rides in the URL, and is absent from the filter when the URL has none", () => {
    expect(parseLogFilters({ before: "2026-12-01T10:00:00.000Z~abc" }).before).toEqual({ at: AT, id: "abc" });
    expect("before" in parseLogFilters({})).toBe(false);
  });
});

describe("paging back", () => {
  it("asks for rows at or before the cursor, minus the ones at its instant with an id not below it", async () => {
    await loadLogSurface("audit", { ...FILTERS, before: { at: AT, id: "audit-050" } }, 10);

    const call = (prisma.auditLog as ReturnType<typeof delegate>).findMany.mock.calls[0]![0] as unknown as {
      where: Rec;
      orderBy: unknown;
    };
    expect(call.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect((call.where.createdAt as Rec).lte).toEqual(AT);
    expect((call.where.createdAt as Rec).gte).toBeInstanceOf(Date);
    expect(call.where.NOT).toEqual({ createdAt: AT, id: { gte: "audit-050" } });
  });

  it("hands back the last row as the next cursor only when the page came back full", async () => {
    state.audit = Array.from({ length: 12 }, (_, index) => auditRow(index));

    const full = await loadLogSurface("audit", FILTERS, 10);
    expect(full.older).toBe(`${AT.toISOString()}~audit-009`);

    const short = await loadLogSurface("audit", FILTERS, 20);
    expect(short.older).toBeNull();

    // Full, and nothing behind it: no link to an empty page.
    const exact = await loadLogSurface("audit", FILTERS, 12);
    expect(exact.older).toBeNull();
  });
});

describe("the reveal log as a surface", () => {
  it("names the env owner by the local part and keeps the record id in the row", async () => {
    state.reveals = [
      {
        id: "rev-1",
        staffId: "env:owner@ibgram.com",
        subjectType: "Lead",
        subjectId: "lead_123",
        field: "phone",
        reason: "Calling back about the demo",
        ipAddress: "10.0.0.2",
        createdAt: AT,
      },
    ];

    const page = await loadLogSurface("reveals", parseLogFilters({ q: "lead_123" }, "reveals"));

    expect(page.rows[0]).toMatchObject({
      who: "owner (env owner)",
      what: "phone on Lead",
      record: "lead_123",
      detail: "Calling back about the demo",
      from: "10.0.0.2",
    });
    expect(page.rows[0]!.who).not.toContain("@");
    const where = (prisma.revealLog as ReturnType<typeof delegate>).findMany.mock.calls[0]![0] as unknown as {
      where: { OR: Rec[] };
    };
    expect(where.where.OR).toHaveLength(4);
  });
});

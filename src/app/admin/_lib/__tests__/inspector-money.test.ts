import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Money in the inspector panel. A tutor's rate is `money.rates`; everything a
 * change history can carry about money — the old rate, the new rate — is
 * `money.view`. Without them the row is not read and the diff line is not
 * drawn: no "—", no "hidden".
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  tutor: null as unknown,
  audit: [] as unknown[],
  tutorArgs: [] as Array<{ select: Record<string, unknown> }>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findFirst: vi.fn(async (args: { select: Record<string, unknown> }) => {
        h.tutorArgs.push(args);
        return h.tutor;
      }),
    },
    auditLog: { findMany: vi.fn(async () => h.audit) },
    thread: { findMany: vi.fn(async () => []) },
    payment: { findMany: vi.fn(async () => []) },
    tuitionPackage: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("../access", () => ({
  can: vi.fn(async (capability: string) => h.held.has(capability)),
  getStaffContext: vi.fn(async () => ({ staffId: "staff-1", scopes: [] })),
  isMissingTableError: () => false,
}));

const { loadInspectorRecord } = await import("../inspector");

const AT = new Date("2026-11-01T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorArgs = [];
  h.tutor = {
    id: "tutor-1",
    slug: "asha",
    userId: null,
    displayName: "Asha Rao",
    headline: null,
    email: null,
    phone: null,
    status: "active",
    verified: true,
    approved: true,
    rating: 4.8,
    reviewCount: 3,
    experienceYears: 6,
    hourlyRate: new Prisma.Decimal("1800.00"),
    currency: "INR",
    createdAt: AT,
    updatedAt: AT,
    deletedAt: null,
    subjects: [],
    locations: [],
    reviews: [],
  };
  h.audit = [
    {
      id: "audit-1",
      action: "tutor.update",
      createdAt: AT,
      metadata: { reason: "Agreed a new rate with the tutor." },
      beforeJson: { status: "draft", hourlyRate: "1500.00" },
      afterJson: { status: "active", hourlyRate: "1800.00" },
      actor: { username: "asha" },
    },
  ];
});

const labels = (record: Awaited<ReturnType<typeof loadInspectorRecord>>) =>
  record?.fields.map((field) => field.label) ?? [];

describe("a tutor's rate in the inspector", () => {
  it("is not read or shown without money.rates", async () => {
    h.held = new Set(["people.view"]);
    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect(h.tutorArgs[0]!.select).toMatchObject({ hourlyRate: false, currency: false });
    expect(labels(record)).not.toContain("Hourly rate");
  });

  it("is shown with money.rates", async () => {
    h.held = new Set(["people.view", "money.rates"]);
    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect(h.tutorArgs[0]!.select).toMatchObject({ hourlyRate: true, currency: true });
    expect(record?.fields.find((field) => field.label === "Hourly rate")?.value).toContain("1,800");
  });
});

describe("a tutor's packages in the inspector", () => {
  const PACK = {
    id: "pack-1",
    subject: "Maths",
    sessionsTotal: 8,
    sessionsUsed: 2,
    status: "active",
    ratePerSession: new Prisma.Decimal("1800.00"),
    currency: "INR",
  };

  it("lists them without the per-session price for money.view without money.rates", async () => {
    h.held = new Set(["people.view", "money.view"]);
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.tuitionPackage.findMany).mockResolvedValueOnce([PACK] as never);

    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect(vi.mocked(prisma.tuitionPackage.findMany).mock.calls[0]![0]).toMatchObject({
      select: { ratePerSession: false, currency: false },
    });
    const packs = record?.related.find((group) => group.label.startsWith("Packages"));
    expect(packs?.items[0]?.detail).toBe("active");
  });

  it("shows the price with money.rates", async () => {
    h.held = new Set(["people.view", "money.view", "money.rates"]);
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.tuitionPackage.findMany).mockResolvedValueOnce([PACK] as never);

    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    const packs = record?.related.find((group) => group.label.startsWith("Packages"));
    expect(packs?.items[0]?.detail).toContain("1,800");
  });
});

describe("the change history in the inspector", () => {
  it("leaves a rate change out of the diff without money.view", async () => {
    h.held = new Set(["people.view", "logs.view"]);
    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect(record?.audit[0]!.diff.map((row) => row.field)).toEqual(["status"]);
    expect(JSON.stringify(record)).not.toContain("1500");
  });

  it("shows it with money.view", async () => {
    h.held = new Set(["people.view", "logs.view", "money.view", "money.rates"]);
    const record = await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect(record?.audit[0]!.diff.map((row) => row.field)).toEqual(["hourlyRate", "status"]);
  });
});

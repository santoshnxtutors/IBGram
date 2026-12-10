import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The inspector's threads, money and students (gap 15): a record comes with
 * its conversations and payments — each behind its own capability — and a
 * table that is not migrated yet drops its group, never the panel.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  scopes: [] as Array<{ kind: string; refId: string }>,
  student: null as unknown,
  tutor: null as unknown,
  lead: null as unknown,
  threads: [] as unknown[],
  payments: [] as unknown[],
  packages: [] as unknown[],
  threadError: null as unknown,
  calls: {} as Record<string, unknown[]>,
}));

const record = (name: string, value: () => unknown) =>
  vi.fn(async (args: unknown) => {
    (h.calls[name] ??= []).push(args);
    return value();
  });

vi.mock("@/lib/db", () => ({
  prisma: {
    studentProfile: { findFirst: record("student", () => h.student) },
    tutor: { findFirst: record("tutor", () => h.tutor) },
    contactLead: { findFirst: record("lead", () => h.lead), findMany: record("siblings", () => []) },
    thread: {
      findMany: record("thread", () => {
        if (h.threadError) throw h.threadError;
        return h.threads;
      }),
    },
    payment: { findMany: record("payment", () => h.payments) },
    tuitionPackage: { findMany: record("package", () => h.packages) },
  },
}));
vi.mock("../access", () => ({
  can: vi.fn(async (capability: string) => h.held.has(capability)),
  getStaffContext: vi.fn(async () => ({ staffId: "staff-1", scopes: h.scopes })),
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { loadInspectorRecord } = await import("../inspector");

const STUDENT = {
  id: "sp-1",
  userId: "u-1",
  phone: "+919876543210",
  parentName: "Priya Menon",
  curriculum: "IB",
  grade: "IB DP Year 1",
  school: "Pathways",
  subjects: ["Physics", "Maths"],
  city: "Gurgaon",
  learningModes: ["online"],
  status: "new",
  createdAt: new Date("2026-11-01T00:00:00.000Z"),
  updatedAt: new Date("2026-11-02T00:00:00.000Z"),
  user: {
    id: "u-1",
    email: "arjun@gmail.com",
    username: "arjun",
    firstName: "Arjun",
    lastName: "Menon",
    lastLoginAt: null,
    deletedAt: null,
  },
};

beforeEach(() => {
  // money.view implies money.rates in resolveAccess; a block on rates is inspector-money.test's case.
  h.held = new Set(["people.view", "convos.view", "money.view", "money.rates"]);
  h.scopes = [];
  h.student = STUDENT;
  h.threads = [
    {
      id: "t-1",
      kind: "dm",
      subject: "Call me on 98765 43210 about physics",
      status: "active",
      lastMessageAt: new Date("2026-12-01T09:00:00.000Z"),
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
    },
  ];
  h.payments = [
    {
      id: "pay-1",
      orderId: "ORD-1",
      status: "paid",
      amount: new Prisma.Decimal("1500.00"),
      currency: "INR",
      paidAt: new Date("2026-11-20T00:00:00.000Z"),
      createdAt: new Date("2026-11-20T00:00:00.000Z"),
    },
  ];
  h.packages = [
    {
      id: "pk-1",
      subject: "Physics",
      sessionsTotal: 10,
      sessionsUsed: 3,
      status: "active",
      ratePerSession: new Prisma.Decimal("1200.50"),
      currency: "INR",
    },
  ];
  h.threadError = null;
  h.calls = {};
});

describe("the student inspector", () => {
  it("shows the record masked, with its conversations, payments and packages", async () => {
    const shown = await loadInspectorRecord({ surface: "students", id: "sp-1" });
    expect(shown).not.toBeNull();
    const field = (label: string) => shown!.fields.find((entry) => entry.label === label);

    expect(field("Email")).toEqual(
      expect.objectContaining({ pii: "email", reveal: { subjectType: "user", subjectId: "u-1", field: "email" } }),
    );
    expect(field("Phone")?.reveal).toEqual({ subjectType: "student", subjectId: "sp-1", field: "phone" });
    expect(JSON.stringify(shown)).not.toContain("arjun@gmail.com");
    expect(JSON.stringify(shown)).not.toContain("9876543210");
    expect(JSON.stringify(shown)).not.toContain("98765 43210");

    const group = (prefix: string) => shown!.related.find((entry) => entry.label.startsWith(prefix));
    expect(group("Recent conversations")?.items[0]).toEqual(
      expect.objectContaining({ id: "t-1", href: "/admin/conversations/t-1" }),
    );
    expect(group("Recent payments")?.items[0]).toEqual(
      expect.objectContaining({ title: "₹1,500.00 · paid", href: "/admin/payments/ORD-1" }),
    );
    expect(group("Packages")?.items[0]).toEqual(
      expect.objectContaining({ title: "Physics · 3 of 10 sessions used", detail: "active · ₹1,200.50 a session" }),
    );

    // Threads it takes part in; payments as the beneficiary or the payer.
    expect(h.calls.thread![0]).toEqual(
      expect.objectContaining({ where: { participants: { some: { userId: "u-1" } } }, take: 5 }),
    );
    expect(h.calls.payment![0]).toEqual(
      expect.objectContaining({ where: { OR: [{ studentId: "u-1" }, { payerUserId: "u-1" }] } }),
    );
    expect(h.calls.package![0]).toEqual(expect.objectContaining({ where: { studentId: "u-1" } }));
  });

  it("reads no conversations or money without those capabilities", async () => {
    h.held = new Set(["people.view"]);
    const shown = await loadInspectorRecord({ surface: "students", id: "sp-1" });
    expect(shown?.related).toEqual([]);
    expect(h.calls.thread).toBeUndefined();
    expect(h.calls.payment).toBeUndefined();
  });

  it("drops a group whose table is not migrated, and only that group", async () => {
    h.threadError = Object.assign(new Error('relation "Thread" does not exist'), { code: "P2021" });
    const shown = await loadInspectorRecord({ surface: "students", id: "sp-1" });
    expect(shown?.related.map((entry) => entry.label)).toEqual(["Recent payments (1)", "Packages (1)"]);
  });

  it("lets any other failure through instead of hiding it", async () => {
    h.threadError = new Error("connection reset");
    await expect(loadInspectorRecord({ surface: "students", id: "sp-1" })).rejects.toThrow("connection reset");
  });

  it("reads a student through the viewer's territory", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.student = null;
    expect(await loadInspectorRecord({ surface: "students", id: "sp-elsewhere" })).toBeNull();
    const where = (h.calls.student![0] as { where: { AND: unknown[] } }).where;
    expect(where.AND[0]).toEqual({ id: "sp-elsewhere" });
  });
});

describe("tutor and lead inspectors", () => {
  it("finds a tutor's threads by participant or by context, and money by tutor", async () => {
    h.tutor = {
      id: "tutor-1",
      slug: "asha",
      userId: "u-9",
      displayName: "Asha Rao",
      headline: null,
      email: null,
      phone: null,
      status: "published",
      verified: true,
      approved: true,
      rating: 4.8,
      reviewCount: 3,
      experienceYears: 6,
      hourlyRate: null,
      currency: "INR",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      deletedAt: null,
      subjects: [],
      locations: [],
      reviews: [],
    };
    h.held = new Set(["people.view", "convos.view", "money.view"]);
    await loadInspectorRecord({ surface: "tutors", id: "tutor-1" });

    expect((h.calls.thread![0] as { where: unknown }).where).toEqual({
      OR: [{ contextType: "Tutor", contextId: "tutor-1" }, { participants: { some: { userId: "u-9" } } }],
    });
    expect((h.calls.payment![0] as { where: unknown }).where).toEqual({ tutorId: "tutor-1" });
    expect((h.calls.package![0] as { where: unknown }).where).toEqual({ tutorId: "tutor-1" });
  });

  it("finds a lead's payments and threads by its address", async () => {
    h.lead = {
      id: "lead-1",
      name: "Priya Menon",
      email: "Priya@Example.com",
      phone: null,
      inquiryType: "home",
      message: "Need a tutor",
      status: "new",
      sourcePage: null,
      ipAddress: null,
      adminNotes: null,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    };
    h.held = new Set(["leads.view", "convos.view", "money.view"]);
    const shown = await loadInspectorRecord({ surface: "leads", id: "lead-1" });

    const address = { equals: "Priya@Example.com", mode: "insensitive" };
    expect((h.calls.payment![0] as { where: unknown }).where).toEqual({ customerEmail: address });
    expect((h.calls.thread![0] as { where: unknown }).where).toEqual({
      participants: { some: { user: { email: address } } },
    });
    // A lead holds no packages of its own.
    expect(h.calls.package).toBeUndefined();
    expect(shown?.related.map((entry) => entry.label)).toEqual(["Recent conversations (1)", "Recent payments (1)"]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

/**
 * What a captured payment turns into, on the two lanes that now write one:
 * a plan bought on `/payment`, and a renewal pressed in the dashboard — by the
 * student, or by a parent on the parent's own card.
 *
 * The cases are the ones that cost money or trust when they go wrong:
 *
 *   - **The package landing on the payer.** A parent's payment must write the
 *     CHILD's package, with the parent beside it as the payer, or the child
 *     cannot see their own lessons and the parent has no record.
 *   - **One invoice, naming both.** §S5's "one receipt": not one per party,
 *     and not one that leaves out whose lessons were bought.
 *   - **Classes nobody agreed to.** A renewal books the weekly time the old
 *     package was taught in. A first purchase has no such time and must book
 *     nothing — an empty timetable is honest, an invented one is a family
 *     marked absent from a class they never knew about.
 *   - **A note read back off the gateway naming somebody else's package.**
 *     The renewal must find nothing rather than copy another family's terms.
 *   - **A timetable table that is not there.** The package is worth more than
 *     its classes; a missing table must not hold back sessions somebody paid
 *     for.
 */

const NOW = new Date("2026-03-15T09:30:00Z");
const DAY = 24 * 60 * 60_000;

const tx = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  tuitionPackage: { findFirst: vi.fn(), create: vi.fn() },
  invoice: { create: vi.fn() },
  teachingSession: { createMany: vi.fn() },
  // The payment's own ledger split, moved into deferred revenue. None posted yet.
  ledgerEntry: { findMany: vi.fn(async () => []), createMany: vi.fn() },
}));

const db = vi.hoisted(() => ({
  payment: { findUnique: vi.fn() },
  tuitionPackage: { findFirst: vi.fn() },
  invoice: { count: vi.fn() },
  user: { findMany: vi.fn() },
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  tutorAvailability: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));

const gateway = vi.hoisted(() => ({ razorpay: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/razorpay", () => ({ razorpay: gateway.razorpay }));

const { fulfilPackage } = await import("../checkout-loader");

/** 16:00 IST on four Tuesdays before NOW — the old package's weekly lesson. */
const TAUGHT = ["2026-02-17", "2026-02-24", "2026-03-03", "2026-03-10"].map((date) => ({
  scheduledAt: new Date(`${date}T10:30:00Z`),
  durationMinutes: 60,
  status: "completed",
  mode: "online",
}));

const OLD_PACKAGE = {
  id: "pkg_old",
  subject: "IB HL Mathematics",
  curriculum: "IB",
  sessionsTotal: 4,
  startsAt: new Date(NOW.getTime() - 30 * DAY),
  // A 45-day package, which the renewal repeats from its own start.
  expiresAt: new Date(NOW.getTime() + 15 * DAY),
};

function paid(over: Record<string, unknown> = {}) {
  return {
    id: "pay_1",
    status: "paid",
    studentId: "stu_1",
    payerUserId: "par_1",
    tutorId: "tut_1",
    amount: new Prisma.Decimal("8000.00"),
    currency: "INR",
    paidAt: NOW,
    note: "IB HL Mathematics — 4 sessions (renewal) for Aarav Mehta",
    ...over,
  };
}

function missingTable() {
  return new Prisma.PrismaClientKnownRequestError("The table does not exist", {
    code: "P2021",
    clientVersion: "6.19.3",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });

  db.payment.findUnique.mockResolvedValue(paid());
  // `findPackage` asks by payment and finds nothing yet; the renewal asks by
  // id, scoped to this student and this tutor, and finds the old package.
  db.tuitionPackage.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.id === "pkg_old" && where.studentId === "stu_1" && where.tutorId === "tut_1" ? OLD_PACKAGE : null,
  );
  gateway.razorpay.mockResolvedValue({
    notes: { renews: "pkg_old", per_session: "2000.00", student_id: "stu_1", payer_id: "par_1" },
  });
  db.user.findMany.mockResolvedValue([
    { id: "stu_1", firstName: "Aarav", lastName: "Mehta", email: "aarav@example.com" },
    { id: "par_1", firstName: "Priya", lastName: "Mehta", email: "priya@example.com" },
  ]);
  // An adult, so the §S6 gate passes and these cases are about the money.
  db.studentProfile.findUnique.mockResolvedValue({ dateOfBirth: new Date(Date.UTC(1990, 0, 1)) });
  db.consentRecord.findMany.mockResolvedValue([]);
  db.invoice.count.mockResolvedValue(0);

  db.teachingSession.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.packageId === "pkg_old" ? TAUGHT : [],
  );
  db.tutorAvailability.findMany.mockResolvedValue([
    { dayOfWeek: 2, startTime: "15:00", endTime: "19:00", timezone: "Asia/Kolkata", isActive: true, effectiveFrom: null, effectiveTo: null },
  ]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([]);

  db.$transaction.mockImplementation(async (run: (client: typeof tx) => unknown) => run(tx));
  tx.tuitionPackage.findFirst.mockResolvedValue(null);
  tx.tuitionPackage.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "pkg_new",
    sessionsTotal: data.sessionsTotal,
    subject: data.subject,
    expiresAt: data.expiresAt,
  }));
  tx.invoice.create.mockResolvedValue({ number: "INV-2026-000001" });
  tx.teachingSession.createMany.mockResolvedValue({ count: 4 });
});

afterEach(() => {
  vi.useRealTimers();
});

const packageData = () => tx.tuitionPackage.create.mock.calls[0]![0]!.data;
const invoiceData = () => tx.invoice.create.mock.calls[0]![0]!.data;
const classRows = () => tx.teachingSession.createMany.mock.calls[0]![0]!.data as Record<string, unknown>[];

describe("fulfilPackage — a parent renewing a child's package", () => {
  it("writes the package on the child, with the parent as the payer", async () => {
    const result = await fulfilPackage("order_1");

    expect(result).toMatchObject({ state: "package", created: true, sessions: 4 });
    expect(packageData()).toMatchObject({
      studentId: "stu_1",
      payerUserId: "par_1",
      tutorId: "tut_1",
      subject: "IB HL Mathematics",
      curriculum: "IB",
      sessionsTotal: 4,
      // The per-lesson figure the order says was charged, as a string.
      ratePerSession: "2000.00",
      paymentId: "pay_1",
    });
  });

  it("issues ONE invoice that names whose lessons these are and whose card paid", async () => {
    await fulfilPackage("order_1");

    expect(tx.invoice.create).toHaveBeenCalledTimes(1);
    expect(invoiceData()).toMatchObject({ studentId: "stu_1", payerUserId: "par_1", tutorId: "tut_1", status: "paid" });
    expect(invoiceData().notes).toBe("Renewal · 4 lessons · for Aarav Mehta, paid by Priya Mehta");
    // What was actually taken, untouched. Never recomputed, never a float.
    expect(invoiceData().amount).toBe(new Prisma.Decimal("8000.00").toString());
  });

  it("repeats the old package's validity from the new start, not a fresh expiry nobody was shown", async () => {
    await fulfilPackage("order_1");
    expect((packageData().expiresAt as Date).toISOString()).toBe(new Date(NOW.getTime() + 45 * DAY).toISOString());
  });

  it("books the renewal into the Tuesday 16:00 the family already keeps, in the same transaction", async () => {
    const result = await fulfilPackage("order_1");

    expect(classRows().map((row) => (row.scheduledAt as Date).toISOString())).toEqual([
      "2026-03-17T10:30:00.000Z",
      "2026-03-24T10:30:00.000Z",
      "2026-03-31T10:30:00.000Z",
      "2026-04-07T10:30:00.000Z",
    ]);
    expect(classRows()[0]).toMatchObject({
      tutorId: "tut_1",
      studentId: "stu_1",
      packageId: "pkg_new",
      subject: "IB HL Mathematics",
      mode: "online",
      status: "scheduled",
    });
    expect(result).toMatchObject({ scheduled: 4 });
  });

  it("finds nothing for a renewal naming a package that is not this student's with this tutor", async () => {
    gateway.razorpay.mockResolvedValue({ notes: { renews: "pkg_someone_else", per_session: "2000.00" } });

    const result = await fulfilPackage("order_1");

    expect(result.state).toBe("none");
    // Scoped in the WHERE, not checked afterwards.
    expect(db.tuitionPackage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "pkg_someone_else", studentId: "stu_1", tutorId: "tut_1" } }),
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("still writes the package when a timetable table is missing, and books no classes", async () => {
    db.teachingSession.findMany.mockRejectedValue(missingTable());

    const result = await fulfilPackage("order_1");

    expect(result).toMatchObject({ state: "package", created: true, scheduled: 0 });
    expect(tx.tuitionPackage.create).toHaveBeenCalledTimes(1);
    expect(tx.teachingSession.createMany).not.toHaveBeenCalled();
  });
});

describe("fulfilPackage — the lanes around it", () => {
  it("does not write a student renewing their own package as a payer", async () => {
    db.payment.findUnique.mockResolvedValue(paid({ payerUserId: null }));

    await fulfilPackage("order_1");

    expect(packageData().payerUserId).toBeNull();
    expect(invoiceData().notes).toBe("Renewal · 4 lessons");
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("books no classes for a first plan purchase, because nothing at checkout agreed a time", async () => {
    db.payment.findUnique.mockResolvedValue(paid({ payerUserId: null }));
    gateway.razorpay.mockResolvedValue({ notes: { plan: "starter", per_session: "2000.00", subject: "IB HL Mathematics" } });

    const result = await fulfilPackage("order_1");

    expect(result).toMatchObject({ state: "package", created: true, sessions: 4, scheduled: 0 });
    expect(tx.teachingSession.createMany).not.toHaveBeenCalled();
    expect(invoiceData().notes).toBe("4 lessons · 4 lessons, valid 45 days");
  });

  it("adds nothing on a replay, and reports the classes already on the timetable", async () => {
    // Razorpay retries a webhook for hours; the second call must find the
    // package rather than write another.
    db.tuitionPackage.findFirst.mockResolvedValue({
      sessionsTotal: 4,
      subject: "IB HL Mathematics",
      expiresAt: null,
      invoices: [{ number: "INV-2026-000001" }],
      _count: { teachingSessions: 4 },
    });

    const result = await fulfilPackage("order_1");

    expect(result).toEqual({
      state: "package",
      created: false,
      sessions: 4,
      subject: "IB HL Mathematics",
      expiresAt: null,
      invoiceNumber: "INV-2026-000001",
      scheduled: 4,
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(gateway.razorpay).not.toHaveBeenCalled();
  });

  it("writes nothing for a payment whose order names neither a plan nor a renewal", async () => {
    gateway.razorpay.mockResolvedValue({ notes: { student_id: "stu_1" } });

    await expect(fulfilPackage("order_1")).resolves.toEqual({
      state: "none",
      reason: "this payment did not buy a plan",
      planless: true,
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

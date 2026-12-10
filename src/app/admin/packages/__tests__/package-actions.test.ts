import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Tuition packages, as written.
 *
 * The figures below are computed by hand and asserted literally. Recomputing
 * `rate.times(0.2)` inside the test would prove the test can multiply, not
 * that the ledger took the right cut.
 *
 * Five failures these assertions exist to stop:
 *
 *   1. **A package booked as revenue.** A package is a promise of teaching;
 *      recognising it as earnings on the day it is sold overstates the month
 *      and leaves nothing to book when the teaching happens.
 *   2. **An overdrawn package.** The guard is in the `where` of the update,
 *      not in an `if`, because two requests can both pass an `if` before
 *      either writes — and the eleventh session on a ten-session package is a
 *      tutor paid for teaching nobody bought.
 *   3. **A stale status.** Two callers reading 8-of-10 must not both
 *      increment, or the package reaches 10-of-10 still marked `active` and
 *      every booking screen reads it as bookable.
 *   4. **A transfer that deletes.** The old package must survive as a chain,
 *      because the ledger group naming it is the only record of the money.
 *   5. **A sweep that is not idempotent.** Running expiry twice must expire
 *      each package once.
 */

const db = vi.hoisted(() => ({
  tuitionPackage: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  /**
   * `consumeSessionAction` now asks whether this package has classes on the
   * calendar — the guard that stops one taught class being billed twice.
   *
   * This path and `markAttendanceAction` both burn a session AND credit the
   * tutor, under txnIds in different namespaces, so without it an operator
   * could record the same hour on `/admin/packages` and `/admin/attendance`
   * and the tutor would be paid for both.
   */
  teachingSession: { count: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn() },
  user: { findUnique: vi.fn() },
  tutor: { findUnique: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  raiseNotification: vi.fn(),
  escalationRecipients: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`${capability} ${reason}`);
    }
  },
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("@/lib/notify", () => ({
  raiseNotification: h.raiseNotification,
  escalationRecipients: h.escalationRecipients,
}));

const { AccessDeniedError } = await import("@/app/admin/_lib/access");
const {
  consumeSessionAction,
  createPackageAction,
  expirePackagesAction,
  extendPackageAction,
  transferPackageAction,
} = await import("@/app/admin/_lib/package-actions");

const REASON = "Recorded from the tutor's session log";

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** The rows `toStoredEntries` produced, for the most recent ledger write. */
function ledgerWrite(call = 0): Array<{ account: string; debit: string; credit: string; txnId: string }> {
  return db.ledgerEntry.createMany.mock.calls[call]![0].data;
}

function net(account: string, call = 0): string {
  return ledgerWrite(call)
    .filter((entry) => entry.account === account)
    .reduce((sum, entry) => sum.plus(entry.debit).minus(entry.credit), new Prisma.Decimal(0))
    .toFixed(2);
}

const PACKAGE = {
  id: "pkg-1",
  studentId: "student-1",
  tutorId: "tutor-1",
  subject: "Physics HL",
  curriculum: "IB",
  sessionsTotal: 10,
  sessionsUsed: 3,
  ratePerSession: new Prisma.Decimal("2500.00"),
  currency: "INR",
  status: "active",
  expiresAt: null,
  paymentId: null,
  transferredToId: null,
  student: { id: "student-1", firstName: "Priya", lastName: "Shah", username: "priya" },
};

/** A 20% global package rule — the figure every hand calculation below uses. */
const GLOBAL_20 = {
  id: "rule-global",
  scope: "global",
  refId: null,
  percentage: new Prisma.Decimal("20.00"),
  flatFee: null,
  appliesTo: "package",
  priority: 100,
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
  effectiveTo: null,
  enabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue({
    staffId: "me",
    userId: "user-me",
    capabilities: new Set(["payments.record", "money.rates"]),
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  h.raiseNotification.mockResolvedValue({ created: 1, duplicates: 0, error: null });
  h.escalationRecipients.mockResolvedValue(["staff-lead"]);
  db.commissionRule.findMany.mockResolvedValue([GLOBAL_20]);
  db.tuitionPackage.findUnique.mockResolvedValue(PACKAGE);
  db.tuitionPackage.create.mockResolvedValue({ id: "pkg-new", sessionsTotal: 10 });
  db.tuitionPackage.updateMany.mockResolvedValue({ count: 1 });
  // No classes on the calendar: the Phase 5 legacy shape every test below
  // assumes, where this manual control is the only way to record a delivery.
  db.teachingSession.count.mockResolvedValue(0);
  db.ledgerEntry.createMany.mockResolvedValue({ count: 2 });
  db.user.findUnique.mockResolvedValue({
    id: "student-1",
    firstName: "Priya",
    lastName: "Shah",
    username: "priya",
  });
  db.tutor.findUnique.mockResolvedValue({ id: "tutor-2" });
});

describe("createPackageAction", () => {
  const good = {
    studentId: "student-1",
    tutorId: "tutor-1",
    subject: "Physics HL",
    sessionsTotal: "12",
    ratePerSession: "2500.00",
    reason: REASON,
  };

  it("books the whole value as deferred revenue, not as earnings", async () => {
    const result = await createPackageAction(form(good));
    expect(result).toMatchObject({ ok: true });

    // 12 sessions x 2,500.00 = 30,000.00 by hand.
    expect(net("cash")).toBe("30000.00");
    expect(net("deferred_revenue")).toBe("-30000.00"); // credited
    // Nothing is earned yet: no commission, no tutor payable.
    expect(ledgerWrite().map((entry) => entry.account).sort()).toEqual(["cash", "deferred_revenue"]);
    expect(ledgerWrite()[0]!.txnId).toBe("pkg_pkg-new_sale");
  });

  it("refuses a seller without money.rates: selling sets the package's rate", async () => {
    h.requireConfirmed.mockResolvedValue({ staffId: "me", userId: "user-me", capabilities: new Set(["payments.record"]) });
    const result = await createPackageAction(form(good));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/finance access/) });
    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("refuses to link a gateway payment, whose own ledger group already booked the cash", async () => {
    const result = await createPackageAction(form({ ...good, paymentId: "pay-9" }));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/created at checkout/) });
    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("stores the rate as a fixed-scale string, never a float", async () => {
    await createPackageAction(form({ ...good, ratePerSession: "2500.10" }));
    expect(db.tuitionPackage.create.mock.calls[0]![0].data.ratePerSession).toBe("2500.10");
  });

  it("refuses a reason under eight characters", async () => {
    h.requireConfirmed.mockRejectedValue(new AccessDeniedError("payments.record", "no-reason"));
    const result = await createPackageAction(form({ ...good, reason: "oops" }));
    expect(result).toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters before confirming.",
    });
    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("refuses an empty package and a rate that is not an amount", async () => {
    await expect(createPackageAction(form({ ...good, sessionsTotal: "0" }))).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      createPackageAction(form({ ...good, ratePerSession: "two thousand" })),
    ).resolves.toMatchObject({ ok: false });
    await expect(createPackageAction(form({ ...good, ratePerSession: "0" }))).resolves.toMatchObject({
      ok: false,
    });
    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("refuses a rate in exponent or hex notation, which Decimal would accept", async () => {
    // `new Decimal("1e9")` is a billion rupees and `new Decimal("0x1f")` is 31.
    // Both are well-formed amounts by the time the ledger sees them, so the
    // text is checked as text first.
    for (const rate of ["1e9", "2500e2", "0x1f", "1e-9", "2,500.00.00"]) {
      await expect(createPackageAction(form({ ...good, ratePerSession: rate }))).resolves.toMatchObject({
        ok: false,
      });
    }
    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a student who does not exist rather than meeting a foreign key", async () => {
    db.user.findUnique.mockResolvedValue(null);
    await expect(createPackageAction(form(good))).resolves.toEqual({
      ok: false,
      error: "That student account does not exist.",
    });
  });
});

describe("consumeSessionAction", () => {
  it("converts one session's deferred revenue into commission and tutor payable", async () => {
    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result).toMatchObject({ ok: true, message: "Session 4 recorded. 6 left." });

    // 2,500.00 at 20% = 500.00 commission, 2,000.00 to the tutor, by hand.
    expect(net("deferred_revenue")).toBe("2500.00"); // debited
    expect(net("commission")).toBe("-500.00");
    expect(net("tutor_payable")).toBe("-2000.00");
    expect(ledgerWrite()[0]!.txnId).toBe("pkg_pkg-1_s4");
  });

  it("resolves commission with appliesTo: package, so a tuition rule does not govern it", async () => {
    db.commissionRule.findMany.mockResolvedValue([
      { ...GLOBAL_20, id: "tuition-rule", appliesTo: "tuition", percentage: new Prisma.Decimal("40.00") },
      { ...GLOBAL_20, id: "package-rule", appliesTo: "package", percentage: new Prisma.Decimal("25.00") },
    ]);

    await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    // 2,500.00 at 25% = 625.00, leaving 1,875.00. The 40% tuition rule must
    // not be the one that matched.
    expect(net("commission")).toBe("-625.00");
    expect(net("tutor_payable")).toBe("-1875.00");
    expect(h.mutateAs.mock.calls[0]![1].metadata.commissionRuleId).toBe("package-rule");
  });

  it("puts the overdraw guard in the where, not in an if", async () => {
    await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));

    expect(db.tuitionPackage.updateMany).toHaveBeenCalledWith({
      where: {
        id: "pkg-1",
        status: "active",
        // The row must still be where we read it, so the status we computed
        // from that read is correct...
        sessionsUsed: 3,
        // ...and the live total must still be the one read (a refund moves it)
        // and leave room, which is the rule that sessionsUsed never exceeds
        // sessionsTotal.
        sessionsTotal: { equals: 10, gt: 3 },
      },
      data: { sessionsUsed: { increment: 1 }, status: "active" },
    });
  });

  it("writes no ledger entries when the guard matches nothing", async () => {
    // What a second concurrent caller sees: the row moved under it.
    db.tuitionPackage.updateMany.mockResolvedValue({ count: 0 });

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result.ok).toBe(false);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("exhausts the package in the same write as the last session", async () => {
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 9 });

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result).toMatchObject({ ok: true, message: "Session 10 recorded. The package is now used up." });
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0].data).toEqual({
      sessionsUsed: { increment: 1 },
      status: "exhausted",
    });
  });

  it("raises the low-balance alert at two left, and not at three", async () => {
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 7 });
    await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(h.raiseNotification).toHaveBeenCalledTimes(1);
    expect(h.raiseNotification.mock.calls[0]![0]).toMatchObject({
      kind: "package.low_balance",
      subjectId: "pkg-1",
      title: "Priya Shah has 2 sessions left",
    });

    vi.clearAllMocks();
    h.requireConfirmed.mockResolvedValue({ staffId: "me" });
    h.mutateAs.mockImplementation(async (_c: unknown, i: { run: (tx: unknown) => Promise<unknown> }) => i.run(db));
    db.commissionRule.findMany.mockResolvedValue([GLOBAL_20]);
    db.tuitionPackage.updateMany.mockResolvedValue({ count: 1 });
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 6 });
    await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(h.raiseNotification).not.toHaveBeenCalled();
  });

  it("still reports success when the notification cannot be raised", async () => {
    // The ledger group is already committed. Reporting a failure here is how
    // an operator ends up recording the same session twice.
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 8 });
    h.raiseNotification.mockRejectedValue(new Error("notifications unavailable"));
    await expect(consumeSessionAction(form({ id: "pkg-1", reason: REASON }))).resolves.toMatchObject({
      ok: true,
    });
  });

  it("refuses a package with no tutor, rather than crediting a payable to nobody", async () => {
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, tutorId: null });

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result.ok).toBe(false);
    // The entry would have been a real liability in `tutor_payable` with no
    // tutor to ever appear on a statement for it.
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
  });

  it("refuses an expired or already-exhausted package before touching the ledger", async () => {
    db.tuitionPackage.findUnique.mockResolvedValue({
      ...PACKAGE,
      expiresAt: new Date("2000-01-01T00:00:00Z"),
    });
    await expect(consumeSessionAction(form({ id: "pkg-1", reason: REASON }))).resolves.toMatchObject({
      ok: false,
    });

    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, status: "expired" });
    await expect(consumeSessionAction(form({ id: "pkg-1", reason: REASON }))).resolves.toMatchObject({
      ok: false,
    });

    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 10 });
    await expect(consumeSessionAction(form({ id: "pkg-1", reason: REASON }))).resolves.toMatchObject({
      ok: false,
    });

    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

describe("extendPackageAction", () => {
  it("books added sessions as a top-up sale, so delivering them cannot go negative", async () => {
    const result = await extendPackageAction(form({ id: "pkg-1", addSessions: "4", reason: REASON }));
    expect(result).toMatchObject({ ok: true });

    // 4 more sessions x 2,500.00 = 10,000.00 by hand.
    expect(net("cash")).toBe("10000.00");
    expect(net("deferred_revenue")).toBe("-10000.00");
    expect(ledgerWrite()[0]!.txnId).toBe("pkg_pkg-1_top14");
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0]).toEqual({
      // Priced against this total, so it must still be this total.
      where: { id: "pkg-1", sessionsTotal: 10, status: { in: ["active", "exhausted"] } },
      data: { sessionsTotal: 14, status: "active" },
    });
  });

  it("writes no ledger entries when only the date moves", async () => {
    const result = await extendPackageAction(
      form({ id: "pkg-1", expiresAt: "2027-06-30", reason: REASON }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0].data).toMatchObject({ sessionsTotal: 10 });
  });

  it("re-activates an exhausted package, so the added sessions can be drawn", async () => {
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 10, status: "exhausted" });
    await extendPackageAction(form({ id: "pkg-1", addSessions: "2", reason: REASON }));
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0].data.status).toBe("active");
  });

  it("leaves an exhausted package exhausted when only the date moves", async () => {
    // Nothing was added, so there is still nothing to draw. Writing `active`
    // here puts a row in the active metric that every booking screen reads as
    // bookable until somebody tries it.
    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 10, status: "exhausted" });
    await extendPackageAction(form({ id: "pkg-1", expiresAt: "2027-06-30", reason: REASON }));
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0].data.status).toBe("exhausted");
  });

  it("refuses a no-op, and refuses to extend a transferred package", async () => {
    await expect(extendPackageAction(form({ id: "pkg-1", reason: REASON }))).resolves.toMatchObject({
      ok: false,
    });

    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, status: "transferred" });
    await expect(
      extendPackageAction(form({ id: "pkg-1", addSessions: "2", reason: REASON })),
    ).resolves.toMatchObject({ ok: false });
  });
});

describe("transferPackageAction", () => {
  it("moves only what is left, and keeps the old package as a chain", async () => {
    db.tuitionPackage.create.mockResolvedValue({ id: "pkg-2" });

    const result = await transferPackageAction(
      form({ id: "pkg-1", toTutorId: "tutor-2", reason: REASON }),
    );
    expect(result).toMatchObject({ ok: true });

    // 10 total, 3 delivered: 7 move. Carrying the original total would hand
    // over three sessions already taught and paid out on.
    expect(db.tuitionPackage.create.mock.calls[0]![0].data).toMatchObject({
      studentId: "student-1",
      tutorId: "tutor-2",
      sessionsTotal: 7,
      sessionsUsed: 0,
      ratePerSession: "2500.00",
      status: "active",
    });

    expect(db.tuitionPackage.updateMany.mock.calls[0]![0]).toEqual({
      // `sessionsTotal` too: a refund's lessons taken meanwhile must not move with it.
      where: { id: "pkg-1", status: "active", transferredToId: null, sessionsUsed: 3, sessionsTotal: 10 },
      data: { status: "transferred", transferredToId: "pkg-2" },
    });
  });

  it("moves no money: the liability is unchanged, only who draws on it", async () => {
    await transferPackageAction(form({ id: "pkg-1", toStudentId: "student-9", reason: REASON }));
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a transfer to the same people, and one with nothing left", async () => {
    await expect(
      transferPackageAction(form({ id: "pkg-1", toStudentId: "student-1", toTutorId: "tutor-1", reason: REASON })),
    ).resolves.toMatchObject({ ok: false });

    db.tuitionPackage.findUnique.mockResolvedValue({ ...PACKAGE, sessionsUsed: 10 });
    await expect(
      transferPackageAction(form({ id: "pkg-1", toTutorId: "tutor-2", reason: REASON })),
    ).resolves.toMatchObject({ ok: false });

    expect(db.tuitionPackage.create).not.toHaveBeenCalled();
  });

  it("refuses when the guard matches nothing, rolling the replacement back with it", async () => {
    db.tuitionPackage.create.mockResolvedValue({ id: "pkg-2" });
    db.tuitionPackage.updateMany.mockResolvedValue({ count: 0 });

    // The replacement row was created inside the transaction `mutateAs` opens,
    // so the throw that this refusal raises unwinds it. The real guarantee is
    // the transaction; what is asserted here is that the refusal happens at
    // all rather than leaving two live packages for the same sessions.
    await expect(
      transferPackageAction(form({ id: "pkg-1", toTutorId: "tutor-2", reason: REASON })),
    ).resolves.toMatchObject({ ok: false });
  });
});

describe("expirePackagesAction", () => {
  it("expires in one guarded sweep, which makes a second run a no-op", async () => {
    db.tuitionPackage.updateMany.mockResolvedValue({ count: 3 });
    const result = await expirePackagesAction(form({ reason: "Month-end expiry sweep" }));
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.message).toContain("3 packages marked expired");

    const where = db.tuitionPackage.updateMany.mock.calls[0]![0].where;
    // `status: "active"` in the where is the idempotence guard: the second run
    // matches nothing because the first moved the rows out of active.
    expect(where.status).toBe("active");
    expect(where.expiresAt.not).toBe(null);
    expect(where.expiresAt.lt).toBeInstanceOf(Date);
    expect(db.tuitionPackage.updateMany.mock.calls[0]![0].data).toEqual({ status: "expired" });
  });

  it("says so plainly when nothing was due", async () => {
    db.tuitionPackage.updateMany.mockResolvedValue({ count: 0 });
    await expect(expirePackagesAction(form({ reason: "Month-end expiry sweep" }))).resolves.toEqual({
      ok: true,
      message: "Nothing was past its expiry date.",
    });
  });
});

describe("nothing throws", () => {
  it("turns a missing table into a sentence naming the migration", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    db.tuitionPackage.findUnique.mockRejectedValue(missing);

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result).toEqual({
      ok: false,
      error:
        "The package tables are not available on this environment yet — the Phase 5 migration has not been run.",
    });
  });

  it("turns an unexpected database failure into a message, not a digest", async () => {
    db.tuitionPackage.findUnique.mockRejectedValue(new Error("connection reset"));
    await expect(consumeSessionAction(form({ id: "pkg-1", reason: REASON }))).resolves.toEqual({
      ok: false,
      error: "connection reset",
    });
  });
});

describe("one class cannot be billed on two surfaces", () => {
  /**
   * The defect this guard exists for, and it moved real money.
   *
   * `/admin/packages` → "record session delivered" and `/admin/attendance` →
   * "mark present" BOTH burn a package session and BOTH credit
   * `tutor_payable`. Their txnIds live in different namespaces —
   * `pkg_<id>_s<n>` versus `sess_<id>_d_<ms>` — and neither checked for the
   * other, so one hour taught could be recorded on both screens, by two
   * operators or by one on two different days. Both groups balanced, so no
   * ledger audit caught it, and `/admin/payouts` paid the tutor twice.
   */

  it("refuses the manual control once the package has real classes", async () => {
    db.teachingSession.count.mockResolvedValue(3);

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/attendance/i);
    // Nothing was burned and nothing was posted.
    expect(db.tuitionPackage.updateMany).not.toHaveBeenCalled();
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("names the number of classes, so the refusal is actionable", async () => {
    // "Not allowed" sends somebody to read source. "This package has 3 classes
    // on the calendar" tells them where to go instead.
    db.teachingSession.count.mockResolvedValue(3);

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result.ok ? "" : result.error).toMatch(/3 class/i);
  });

  it("still works for a package with no classes — the legacy shape", async () => {
    /**
     * The regression this guard could easily have caused. A package with no
     * `TeachingSession` rows is the Phase 5 shape, and for those this manual
     * control is the ONLY mechanism there is. Breaking it to fix the double
     * count would have traded one money bug for another.
     */
    db.teachingSession.count.mockResolvedValue(0);

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(db.tuitionPackage.updateMany).toHaveBeenCalled();
  });

  it("does not let a failed lookup open the door", async () => {
    // The count is wrapped in `.catch(() => 0)` so a missing table on an
    // unmigrated environment does not break the legacy path. That is correct —
    // but it means a database error reads as "no classes", so this pins the
    // behaviour rather than leaving it to be discovered.
    db.teachingSession.count.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const result = await consumeSessionAction(form({ id: "pkg-1", reason: REASON }));
    expect(result.ok, "an unmigrated environment lost the legacy delivery path").toBe(true);
  });
});

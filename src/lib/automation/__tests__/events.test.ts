import { beforeEach, describe, expect, it, vi } from "vitest";

const fireEvent = vi.fn();
vi.mock("../run", () => ({ fireEvent: (...args: unknown[]) => fireEvent(...args) }));

const h = vi.hoisted(() => ({
  dispatchEvent: vi.fn(),
  packageFind: vi.fn(),
  tutorFind: vi.fn(),
  familyFind: vi.fn(),
}));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: h.dispatchEvent }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tuitionPackage: { findUnique: h.packageFind },
    tutor: { findUnique: h.tutorFind },
    familyMember: { findMany: h.familyFind },
  },
}));

const { classAudience, crossedLowBalance, emitEvent, emitLowBalance } = await import("../emit");
const { canEverFire } = await import("@/app/admin/_lib/rule-options");

beforeEach(() => {
  fireEvent.mockReset().mockResolvedValue([]);
  h.dispatchEvent.mockReset().mockResolvedValue({});
  h.packageFind.mockReset().mockResolvedValue({ studentId: "stu-1", payerUserId: "parent-1", tutor: { userId: "tut-1" } });
  h.tutorFind.mockReset().mockResolvedValue({ userId: "tut-1" });
  h.familyFind.mockReset().mockResolvedValue([{ userId: "parent-1", role: "parent" }]);
});

describe("package.low_balance", () => {
  it("fires once, on the delivery that crosses from 3 left to 2", async () => {
    const pkg = { id: "p1", sessionsTotal: 10, status: "active" };
    for (let used = 0; used < 10; used += 1) await emitLowBalance(pkg, used, used + 1);
    expect(fireEvent).toHaveBeenCalledTimes(1);
    // The fifth argument is the parent run: none, since a delivery is not an
    // automation action.
    expect(fireEvent).toHaveBeenCalledWith(
      "package.low_balance",
      "TuitionPackage",
      "p1",
      expect.objectContaining({ sessionsRemaining: 2 }),
      null,
    );
  });

  it("does not treat running out as low", () => {
    expect(crossedLowBalance(3, 0, 3)).toBe(false);
    expect(crossedLowBalance(10, 7, 8)).toBe(true);
    expect(crossedLowBalance(10, 8, 9)).toBe(false);
  });

  it("raises package.low for the matrix once, naming the package's people", async () => {
    const pkg = { id: "p1", sessionsTotal: 10, status: "active" };
    for (let used = 0; used < 10; used += 1) await emitLowBalance(pkg, used, used + 1);

    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(h.dispatchEvent).toHaveBeenCalledWith({
      type: "package.low",
      subjectType: "TuitionPackage",
      subjectId: "p1",
      payload: { userIds: ["stu-1", "parent-1", "tut-1"], sessionsRemaining: 2, sessionsTotal: 10 },
    });
  });

  it("raises no package.low when the package names nobody", async () => {
    // With no ids a `student` rule resolves to every student on the platform.
    h.packageFind.mockResolvedValue({ studentId: null, payerUserId: null, tutor: null });
    await emitLowBalance({ id: "p1", sessionsTotal: 10 }, 7, 8);
    expect(fireEvent).toHaveBeenCalledTimes(1);
    expect(h.dispatchEvent).not.toHaveBeenCalled();
  });
});

describe("emitEvent", () => {
  it("swallows a failing rule run, so the caller's committed write stands", async () => {
    fireEvent.mockRejectedValue(new Error("rule exploded"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(emitEvent("payment.failed", "Payment", "pay-1", {})).resolves.toBeUndefined();
    spy.mockRestore();
  });

  it("passes the causing run on, so the hop guard can count the chain", async () => {
    await emitEvent("lead.created", "Lead", "lead-1", {}, "run_parent_1");
    expect(fireEvent).toHaveBeenCalledWith("lead.created", "Lead", "lead-1", {}, "run_parent_1");
  });
});

describe("classAudience", () => {
  it("names the student, the family's parents and the tutor's login", async () => {
    await expect(classAudience({ studentId: "stu-1", tutorId: "tutor-1" })).resolves.toEqual([
      "stu-1",
      "tut-1",
      "parent-1",
    ]);
    expect(h.tutorFind).toHaveBeenCalledWith({ where: { id: "tutor-1" }, select: { userId: true } });
  });

  it("names a parent whose role an import stored as \"Parent\", and no other member of the household", async () => {
    // `role` is free text. Filtered as Prisma filters it, so an exact match
    // in the query leaves these parents out of the people a class event names.
    const household = [
      { userId: "stu-1", role: "student" },
      { userId: "par-a", role: "Parent" },
      { userId: "par-b", role: " parent" },
      { userId: "par-c", role: "GUARDIAN" },
      { userId: "stu-2", role: "student" },
    ];
    h.familyFind.mockImplementation(async ({ where }: { where: { role?: { in: string[] } } }) =>
      household.filter((row) => !where.role || where.role.in.includes(row.role)),
    );

    await expect(classAudience({ studentId: "stu-1", tutorId: "tutor-1" })).resolves.toEqual([
      "stu-1",
      "tut-1",
      "par-a",
      "par-b",
      "par-c",
    ]);
  });

  it("falls back to the student alone when the lookup fails", async () => {
    h.tutorFind.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(classAudience({ studentId: "stu-1", tutorId: "tutor-1" })).resolves.toEqual(["stu-1"]);
    spy.mockRestore();
  });

  it("is empty for a class with no student and a tutor with no login", async () => {
    h.tutorFind.mockResolvedValue({ userId: null });
    await expect(classAudience({ studentId: null, tutorId: "tutor-1" })).resolves.toEqual([]);
    expect(h.familyFind).not.toHaveBeenCalled();
  });
});

describe("canEverFire", () => {
  it("says wired events and swept triggers can fire, and unknown events cannot", () => {
    expect(canEverFire({ kind: "event", event: "payment.failed" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "package.low_balance" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "lead.created" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "tutor.exploded" })).toBe(false);
    // Changed from false: `sweepConditionRules` now evaluates condition triggers.
    expect(canEverFire({ kind: "condition", subject: "Lead" })).toBe(true);
    expect(canEverFire({ kind: "schedule", everyMinutes: 5, subject: "Lead" })).toBe(true);
  });
});

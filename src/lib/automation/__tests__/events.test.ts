import { beforeEach, describe, expect, it, vi } from "vitest";

const fireEvent = vi.fn();
vi.mock("../run", () => ({ fireEvent: (...args: unknown[]) => fireEvent(...args) }));

const { crossedLowBalance, emitEvent, emitLowBalance } = await import("../emit");
const { canEverFire } = await import("@/app/admin/_lib/rule-options");

beforeEach(() => {
  fireEvent.mockReset().mockResolvedValue([]);
});

describe("package.low_balance", () => {
  it("fires once, on the delivery that crosses from 3 left to 2", async () => {
    const pkg = { id: "p1", sessionsTotal: 10, status: "active" };
    for (let used = 0; used < 10; used += 1) await emitLowBalance(pkg, used, used + 1);
    expect(fireEvent).toHaveBeenCalledTimes(1);
    expect(fireEvent).toHaveBeenCalledWith("package.low_balance", "TuitionPackage", "p1", expect.objectContaining({ sessionsRemaining: 2 }));
  });

  it("does not treat running out as low", () => {
    expect(crossedLowBalance(3, 0, 3)).toBe(false);
    expect(crossedLowBalance(10, 7, 8)).toBe(true);
    expect(crossedLowBalance(10, 8, 9)).toBe(false);
  });
});

describe("emitEvent", () => {
  it("swallows a failing rule run, so the caller's committed write stands", async () => {
    fireEvent.mockRejectedValue(new Error("rule exploded"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(emitEvent("payment.failed", "Payment", "pay-1", {})).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe("canEverFire", () => {
  it("says wired events can fire and unknown ones cannot", () => {
    expect(canEverFire({ kind: "event", event: "payment.failed" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "package.low_balance" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "lead.created" })).toBe(true);
    expect(canEverFire({ kind: "event", event: "tutor.exploded" })).toBe(false);
    expect(canEverFire({ kind: "condition", subject: "Lead" })).toBe(false);
    expect(canEverFire({ kind: "schedule", everyMinutes: 5, subject: "Lead" })).toBe(true);
  });
});

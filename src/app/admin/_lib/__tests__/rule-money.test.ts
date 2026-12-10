import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * A rule condition on money is a way to read money without `money.view`:
 * "amount is more than 5000 → notify me", or a test against one named payment,
 * answers yes or no about a figure the person may not see. So writing such a
 * condition, and testing a rule that has one, needs `money.view` as well as
 * `automation.manage`.
 */

const db = vi.hoisted(() => ({
  automationRule: { findUnique: vi.fn(), create: vi.fn(async () => ({ id: "rule-1", name: "Big" })) },
  payment: { findUnique: vi.fn(async () => ({ id: "pay-1", amount: "9000.00", status: "paid" })) },
}));
const h = vi.hoisted(() => ({
  held: new Set<string>(["automation.manage"]),
  mutateAs: vi.fn(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db)),
  runRule: vi.fn(async () => ({ status: "ok", steps: [] })),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: vi.fn(async () => true) }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "s1", userId: "u1", capabilities: h.held })),
  requireConfirmed: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("@/lib/automation/run", () => ({ runRule: h.runRule }));
vi.mock("@/lib/automation/kill-switch", () => ({ setKillSwitch: vi.fn() }));
vi.mock("@/lib/automation/starter-rules", () => ({ seedStarterRules: vi.fn() }));

const { createRuleAction, testRuleAction } = await import("../rule-actions");
const { isMoneyField, moneyFieldsIn } = await import("../rule-options");

const ACTIONS = [{ type: "notify", title: "Big payment", priority: "normal" }];
const ON_PAYMENTS = { kind: "schedule", everyMinutes: 60, subject: "Payment" };
const BIG = { all: [{ field: "status", op: "eq", value: "paid" }, { field: "amount", op: "gt", value: 5000 }] };

beforeEach(() => {
  vi.clearAllMocks();
  h.held = new Set(["automation.manage"]);
});

describe("moneyFieldsIn", () => {
  it("finds money tests at any depth, on the rule's own subject", () => {
    const tree = { any: [{ not: { field: "amount", op: "lt", value: 10 } }, { field: "status", op: "eq", value: "paid" }] };
    expect(moneyFieldsIn(tree, "Payment")).toEqual(["amount"]);
    expect(moneyFieldsIn({ all: [{ field: "hourlyRate", op: "gt", value: 1 }] }, "Tutor")).toEqual(["hourlyRate"]);
    expect(moneyFieldsIn({ all: [{ field: "stage", op: "eq", value: "won" }] }, "Lead")).toEqual([]);
  });

  it("reads a generic name as money only where it is money, and on any subject for an event rule", () => {
    expect(isMoneyField("value", "Lead")).toBe(true);
    expect(isMoneyField("value", "DemoBooking")).toBe(false);
    expect(isMoneyField("value", null)).toBe(true);
    expect(isMoneyField("payload.amount", "WorkItem")).toBe(true);
    expect(isMoneyField("sessionsTotal", "TuitionPackage")).toBe(false);
  });
});

describe("createRuleAction", () => {
  const draft = { name: "Big payments", hourlyCeiling: 10, trigger: ON_PAYMENTS, conditions: BIG, actions: ACTIONS };

  it("refuses a condition on amount without money.view, and stores nothing", async () => {
    const result = await createRuleAction(draft);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("amount needs finance access") });
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("saves it for someone with money.view", async () => {
    h.held.add("money.view");
    expect(await createRuleAction(draft)).toMatchObject({ ok: true });
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
  });

  it("does not stand in the way of a rule with no money in it", async () => {
    const result = await createRuleAction({ ...draft, conditions: { all: [{ field: "status", op: "eq", value: "failed" }] } });
    expect(result).toMatchObject({ ok: true });
  });
});

describe("testRuleAction", () => {
  beforeEach(() => {
    db.automationRule.findUnique.mockResolvedValue({
      id: "rule-1",
      name: "Big payments",
      trigger: ON_PAYMENTS,
      conditions: BIG,
      actions: ACTIONS,
      enabled: true,
      dryRun: true,
      hourlyCeiling: 10,
    });
  });

  it("refuses to say whether a payment matches a money test, before reading the payment", async () => {
    const result = await testRuleAction("rule-1", "pay-1");
    expect(result).toEqual({ ok: false, error: expect.stringContaining("Testing a rule that tests amount") });
    expect(db.payment.findUnique).not.toHaveBeenCalled();
    expect(h.runRule).not.toHaveBeenCalled();
  });

  it("runs the test for someone with money.view", async () => {
    h.held.add("money.view");
    expect(await testRuleAction("rule-1", "pay-1")).toMatchObject({ ok: true, matched: true });
    expect(h.runRule).toHaveBeenCalledTimes(1);
  });
});

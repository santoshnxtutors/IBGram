import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * "Test this rule against record X" reads record X. A pasted id from outside
 * the tester's territory or record reach is answered like an id that does not
 * exist, and the row is never read.
 */

const db = vi.hoisted(() => ({
  automationRule: { findUnique: vi.fn() },
  lead: { findUnique: vi.fn(async () => ({ id: "lead-1", stage: "new" })) },
  workItem: { findUnique: vi.fn(async () => ({ id: "work-1", status: "open" })) },
  tutor: { findUnique: vi.fn(async () => ({ id: "tutor-1", status: "active" })) },
  payment: { findUnique: vi.fn(async () => ({ id: "pay-1", status: "paid" })) },
}));
const h = vi.hoisted(() => ({
  ctx: { staffId: "s1", userId: "u1", capabilities: new Set(["automation.manage"]) },
  inTerritory: vi.fn(async () => true),
  runRule: vi.fn(async () => ({ status: "ok", steps: [] })),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: vi.fn(async () => true) }));
vi.mock("../audit", () => ({ mutateAs: vi.fn(async () => undefined), AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: vi.fn(async () => h.ctx),
  requireConfirmed: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("../record-scope", () => ({ inTerritory: h.inTerritory }));
vi.mock("@/lib/automation/run", () => ({ runRule: h.runRule }));
vi.mock("@/lib/automation/kill-switch", () => ({ setKillSwitch: vi.fn() }));
vi.mock("@/lib/automation/starter-rules", () => ({ seedStarterRules: vi.fn() }));

const { testRuleAction } = await import("../rule-actions");

function ruleOn(subject: string) {
  db.automationRule.findUnique.mockResolvedValue({
    id: "rule-1",
    name: "Stale",
    trigger: { kind: "schedule", everyMinutes: 60, subject },
    conditions: { all: [{ field: "status", op: "eq", value: "x" }] },
    actions: [{ type: "notify", title: "Look", priority: "normal" }],
    enabled: true,
    dryRun: true,
    hourlyCeiling: 10,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.inTerritory.mockResolvedValue(true);
});

describe("testRuleAction's record check", () => {
  it.each([
    ["Lead", "lead-1", "demandLead", db.lead],
    ["WorkItem", "work-1", "workItem", db.workItem],
    ["Tutor", "tutor-1", "tutor", db.tutor],
  ] as const)("refuses a %s outside their reach without reading it", async (subject, id, kind, table) => {
    ruleOn(subject);
    h.inTerritory.mockResolvedValue(false);

    expect(await testRuleAction("rule-1", id)).toEqual({ ok: false, error: `No ${subject} has the id ${id}.` });
    expect(h.inTerritory).toHaveBeenCalledWith(h.ctx, kind, id);
    expect(table.findUnique).not.toHaveBeenCalled();
    expect(h.runRule).not.toHaveBeenCalled();
  });

  it("tests a record inside their reach", async () => {
    ruleOn("Lead");
    expect(await testRuleAction("rule-1", "lead-1")).toMatchObject({ ok: true });
    expect(db.lead.findUnique).toHaveBeenCalledWith({ where: { id: "lead-1" } });
  });

  it("does not ask about a subject record-scope has no kind for", async () => {
    ruleOn("Payment");
    expect(await testRuleAction("rule-1", "pay-1")).toMatchObject({ ok: true });
    expect(h.inTerritory).not.toHaveBeenCalled();
  });
});

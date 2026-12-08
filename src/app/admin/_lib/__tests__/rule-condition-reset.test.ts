import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Editing a condition rule's question forgets the answers it remembered.
 *
 * `AutomationConditionState` holds each record's last answer so the rule fires
 * on false -> true only. Kept across a change of conditions, every record the
 * edit made true would read as a fresh edge and the rule would fire on all of
 * them at once: a bulk send nobody asked for.
 */

const db = vi.hoisted(() => ({
  automationRule: { findUnique: vi.fn(), update: vi.fn(async () => ({ id: "rule-1" })) },
  automationConditionState: { deleteMany: vi.fn(async () => ({ count: 3 })) },
}));
const h = vi.hoisted(() => ({
  requireCapability: vi.fn(async () => ({ staffId: "s1", userId: "u1" })),
  mutateAs: vi.fn(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db)),
  tableReady: vi.fn(async () => true),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.tableReady }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: h.requireCapability,
  requireConfirmed: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));
vi.mock("@/lib/automation/run", () => ({ runRule: vi.fn() }));
vi.mock("@/lib/automation/kill-switch", () => ({ setKillSwitch: vi.fn() }));
vi.mock("@/lib/automation/starter-rules", () => ({ seedStarterRules: vi.fn() }));

const { updateRuleAction } = await import("../rule-actions");

const TRIGGER = { kind: "condition", subject: "Lead" };
const HOT = { all: [{ field: "stage", op: "eq", value: "hot" }] };
const ACTIONS = [{ type: "notify", title: "Hot lead", priority: "normal" }];

beforeEach(() => {
  vi.clearAllMocks();
  db.automationRule.findUnique.mockResolvedValue({
    id: "rule-1",
    name: "Hot lead",
    trigger: TRIGGER,
    conditions: HOT,
    actions: ACTIONS,
    hourlyCeiling: 100,
    dryRun: false,
  });
});

describe("updateRuleAction and condition state", () => {
  it("forgets the remembered answers when the conditions change", async () => {
    const result = await updateRuleAction("rule-1", {
      name: "Hot lead",
      hourlyCeiling: 100,
      trigger: TRIGGER,
      conditions: { all: [{ field: "stage", op: "eq", value: "warm" }] },
      actions: ACTIONS,
    });

    expect(result).toMatchObject({ ok: true });
    expect(db.automationConditionState.deleteMany).toHaveBeenCalledWith({ where: { ruleId: "rule-1" } });
  });

  it("keeps them for an edit that leaves the question alone", async () => {
    const result = await updateRuleAction("rule-1", {
      name: "Hot lead, renamed",
      hourlyCeiling: 50,
      trigger: TRIGGER,
      conditions: HOT,
      actions: ACTIONS,
    });

    expect(result).toMatchObject({ ok: true });
    expect(db.automationConditionState.deleteMany).not.toHaveBeenCalled();
  });

  it("keeps a campaign's saved view through a builder edit, so it stays send-once", async () => {
    const email = [{ type: "email", to: "subject", templateKey: "tutor.verification_nudge" }];
    db.automationRule.findUnique.mockResolvedValue({
      id: "rule-1",
      name: "Nudge",
      trigger: { kind: "schedule", everyMinutes: 60, subject: "Tutor", viewId: "view-1", viewName: "Unverified tutors" },
      conditions: {},
      actions: email,
      hourlyCeiling: 100,
      dryRun: false,
    });

    // The builder sends a bare schedule trigger: no viewId.
    await updateRuleAction("rule-1", {
      name: "Nudge, daily",
      hourlyCeiling: 100,
      trigger: { kind: "schedule", everyMinutes: 1440, subject: "Tutor" },
      conditions: {},
      actions: email,
    });

    const written = (db.automationRule.update.mock.calls[0] as unknown as [{ data: { trigger: unknown } }])[0].data.trigger;
    expect(written).toEqual({ kind: "schedule", everyMinutes: 1440, subject: "Tutor", viewId: "view-1", viewName: "Unverified tutors" });
  });

  it("touches nothing before the migration", async () => {
    h.tableReady.mockResolvedValueOnce(false);
    await updateRuleAction("rule-1", {
      name: "Hot lead",
      hourlyCeiling: 100,
      trigger: { kind: "condition", subject: "Tutor" },
      conditions: HOT,
      actions: ACTIONS,
    });
    expect(db.automationConditionState.deleteMany).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Dry run takes no real action — tested against the REAL executor.
 *
 * `dry-run.test.ts` mocks `../actions`, so it exercises a hand-written fake
 * whose first line is `if (ctx.dryRun)`. That fake is dry-run-safe by
 * construction, which means the test passes whether or not the real module is.
 * A review found exactly that: the suite was green while `run.ts` reached
 * `tripCeiling` on a dry run, disabling the rule and raising urgent
 * notifications — both real writes, both invisible to a test that never ran
 * the real code.
 *
 * So this file mocks the DATABASE and the side-effecting services instead, and
 * runs `runAction` itself. The assertion is not "the right branch was taken";
 * it is "no write, no email, no fetch happened at all". That claim cannot be
 * satisfied by a stub, because the stub is what is under test.
 */

const db = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    groupBy: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    create: vi.fn(async () => ({ id: "x" })),
    createMany: vi.fn(async () => ({ count: 0 })),
    update: vi.fn(async () => ({ id: "x" })),
    updateMany: vi.fn(async () => ({ count: 0 })),
    upsert: vi.fn(async () => ({ id: "x" })),
    delete: vi.fn(async () => ({ id: "x" })),
  });
  return {
    lead: model(),
    tutor: model(),
    studentProfile: model(),
    payment: model(),
    tuitionPackage: model(),
    demoBooking: model(),
    workItem: model(),
    staffMember: model(),
    user: model(),
    notification: model(),
    auditLog: model(),
    automationRule: model(),
    automationRun: model(),
    $transaction: vi.fn(async (fn: unknown) =>
      typeof fn === "function"
        ? await (fn as (tx: unknown) => Promise<unknown>)(txProxy)
        : undefined,
    ),
  };
});

/** Every `tx.<model>.<write>` lands on the same spies the assertions read. */
const txProxy: Record<string, unknown> = db as unknown as Record<string, unknown>;

const services = vi.hoisted(() => ({
  sendGuardedEmail: vi.fn(async () => ({ ok: true })),
  raiseNotification: vi.fn(async () => ({ id: "n1" })),
  pickOwner: vi.fn(() => ({ ownerId: "staff-1", strategy: "round-robin", reason: "test" })),
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: services.sendGuardedEmail }));
vi.mock("@/lib/notify", () => ({ raiseNotification: services.raiseNotification }));
vi.mock("@/lib/leads/routing", () => ({ pickOwner: services.pickOwner }));
vi.mock("@/lib/emails", () => ({
  tutorProfileReminderEmail: () => ({ subject: "s", html: "h", text: "t" }),
}));

const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
vi.stubGlobal("fetch", fetchSpy);

const { runAction } = await import("../actions");
import type { Action, RunContext } from "../types";

const NOW = new Date("2026-11-12T11:00:00.000Z");

function ctx(dryRun: boolean): RunContext {
  return {
    ruleId: "rule-1",
    subjectType: "Lead",
    subjectId: "lead-1",
    subject: { id: "lead-1", stage: "new", ownerId: null, email: "x@example.com" },
    dryRun,
    hop: 0,
    parentRunId: null,
    now: NOW,
  };
}

/** Every action shape, so no branch escapes the sweep. */
const EVERY_ACTION: Action[] = [
  { type: "assign", strategy: "round-robin" },
  { type: "assign", strategy: "named", staffId: "staff-9" },
  { type: "notify", title: "Look at this", body: "please", priority: "urgent" },
  { type: "email", to: "subject", templateKey: "tutor.profile-reminder" },
  { type: "set-field", field: "stage", value: "contacted" },
  { type: "create-job", jobType: "callback", title: "Call them", dueInMinutes: 60 },
  { type: "webhook", url: "https://example.com/hook", payload: { a: 1 } },
  { type: "wait", minutes: 15 },
];

/** Spies that must never fire during a dry run. */
function writeSpies() {
  const out: Array<{ name: string; spy: { mock: { calls: unknown[] } } }> = [];
  for (const [model, methods] of Object.entries(db)) {
    if (model.startsWith("$")) continue;
    for (const [method, spy] of Object.entries(methods as Record<string, unknown>)) {
      if (!/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/.test(method)) continue;
      out.push({ name: `${model}.${method}`, spy: spy as { mock: { calls: unknown[] } } });
    }
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchSpy.mockClear();
});

describe("a dry run writes nothing, anywhere", () => {
  it.each(EVERY_ACTION.map((a) => [a.type + (("strategy" in a) ? `:${a.strategy}` : ""), a] as const))(
    "%s performs zero writes, emails or network calls",
    async (_label, action) => {
      const step = await runAction(action, ctx(true));

      // The step is still recorded — a dry run that reported nothing would be
      // useless. It just must not have DONE anything.
      expect(step.status).toBe("would");

      for (const { name, spy } of writeSpies()) {
        expect(spy.mock.calls.length, `${name} was called during a dry run`).toBe(0);
      }
      expect(services.sendGuardedEmail, "an email was sent during a dry run").not.toHaveBeenCalled();
      expect(
        services.raiseNotification,
        "a notification was raised during a dry run",
      ).not.toHaveBeenCalled();
      expect(fetchSpy, "a webhook fired during a dry run").not.toHaveBeenCalled();
    },
  );

  it("describes what it would have done, so the trace is worth reading", async () => {
    // A dry run whose steps say only "would" tells an operator nothing about
    // whether the rule is correct.
    for (const action of EVERY_ACTION) {
      const step = await runAction(action, ctx(true));
      expect(step.detail, `${action.type} gave no detail`).toBeTruthy();
      expect(step.detail!.length).toBeGreaterThan(5);
    }
  });
});

describe("a real run is not silently inert", () => {
  /**
   * The other half of the claim, and the reason this file is not merely
   * "assert nothing happened": a gate that blocked EVERY run would pass every
   * assertion above while making automation useless. At least one real write
   * has to reach the database when `dryRun` is false.
   */
  it("reaches the database when dryRun is false", async () => {
    db.$transaction.mockClear();

    await runAction({ type: "set-field", field: "stage", value: "contacted" }, ctx(false));

    const touched =
      db.$transaction.mock.calls.length > 0 ||
      writeSpies().some(({ spy }) => spy.mock.calls.length > 0);

    expect(touched, "a real run performed no write at all — the gate is stuck on").toBe(true);
  });
});

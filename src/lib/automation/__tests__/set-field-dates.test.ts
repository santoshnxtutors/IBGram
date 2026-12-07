import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * `set-field` on a timestamp column.
 *
 * A rule is authored in a form, so every value arrives as JSON. A DateTime
 * column handed the string "now" makes Prisma throw at the moment the rule
 * fires — in a background sweep, where the only trace is a failed run nobody
 * is watching.
 *
 * It matters because stamping a timestamp is how a scheduled sweep marks its
 * own work done. The starter rule "email the 24-hour demo reminder, then set
 * `reminder24SentAt`" is the example: without the stamp, that rule emails the
 * same family every thirty minutes until their demo happens. So this is not a
 * type-conversion nicety, it is what stands between a reminder and a flood.
 */

const db = vi.hoisted(() => {
  const updates: Array<{ model: string; data: Record<string, unknown>; where: unknown }> = [];

  const model = (name: string) => ({
    findUnique: vi.fn(async () => ({ id: "s-1", reminder24SentAt: null, status: "confirmed" })),
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    create: vi.fn(async () => ({ id: "x" })),
    update: vi.fn(async () => ({ id: "x" })),
    updateMany: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
      updates.push({ model: name, data: args.data, where: args.where });
      return { count: 1 };
    }),
    upsert: vi.fn(async () => ({ id: "x" })),
  });

  const client: Record<string, unknown> = {
    lead: model("lead"),
    tutor: model("tutor"),
    studentProfile: model("studentProfile"),
    payment: model("payment"),
    tuitionPackage: model("tuitionPackage"),
    demoBooking: model("demoBooking"),
    workItem: model("workItem"),
    staffMember: model("staffMember"),
    user: model("user"),
    notification: model("notification"),
    auditLog: model("auditLog"),
    automationRule: model("automationRule"),
    automationRun: model("automationRun"),
    updates,
  };

  client.$transaction = vi.fn(async (fn: unknown) =>
    typeof fn === "function" ? await (fn as (tx: unknown) => Promise<unknown>)(client) : undefined,
  );

  return client as typeof client & {
    updates: typeof updates;
  };
});

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn(async () => ({ id: "n" })) }));
vi.mock("@/lib/leads/routing", () => ({
  pickOwner: vi.fn(() => ({ ownerId: "s-1", strategy: "round-robin", reason: "t" })),
}));

const { runAction } = await import("../actions");
import type { RunContext } from "../types";

const NOW = new Date("2026-11-12T11:00:00.000Z");

function ctx(subjectType: RunContext["subjectType"], subject: Record<string, unknown>): RunContext {
  return {
    ruleId: "rule-1",
    subjectType,
    subjectId: "s-1",
    subject,
    dryRun: false,
    hop: 0,
    parentRunId: null,
    now: NOW,
  };
}

beforeEach(() => {
  db.updates.length = 0;
  vi.clearAllMocks();
});

describe('"now" on a date column', () => {
  it("writes the run's clock, not a string", async () => {
    const step = await runAction(
      { type: "set-field", field: "reminder24SentAt", value: "now" },
      ctx("DemoBooking", { id: "s-1", reminder24SentAt: null }),
    );

    expect(step.status).toBe("done");
    const written = db.updates.at(-1)!;
    expect(written.data.reminder24SentAt).toBeInstanceOf(Date);
    expect(written.data.reminder24SentAt).toEqual(NOW);
  });

  it("uses the run's clock rather than wall-clock time", async () => {
    // Every step of one run shares a single timestamp. Two fields stamped a
    // few milliseconds apart make a later "which happened first" question
    // unanswerable.
    await runAction(
      { type: "set-field", field: "noShowAt", value: "NOW" },
      ctx("DemoBooking", { id: "s-1", noShowAt: null }),
    );

    expect(db.updates.at(-1)!.data.noShowAt).toEqual(NOW);
  });

  it("accepts an ISO timestamp", async () => {
    await runAction(
      { type: "set-field", field: "dueAt", value: "2026-12-25T09:00:00.000Z" },
      ctx("WorkItem", { id: "s-1", dueAt: null }),
    );

    expect(db.updates.at(-1)!.data.dueAt).toEqual(new Date("2026-12-25T09:00:00.000Z"));
  });

  it("accepts null, to clear the stamp", async () => {
    await runAction(
      { type: "set-field", field: "nextActionAt", value: null },
      ctx("Lead", { id: "s-1", nextActionAt: new Date() }),
    );

    expect(db.updates.at(-1)!.data.nextActionAt).toBeNull();
  });

  it("refuses an unparseable value with a readable message, and writes nothing", async () => {
    // Passing it through for Prisma to reject would give the rule author a
    // query-engine stack trace instead of the name of the field they got
    // wrong.
    const step = await runAction(
      { type: "set-field", field: "reminder24SentAt", value: "tomorrow-ish" },
      ctx("DemoBooking", { id: "s-1", reminder24SentAt: null }),
    );

    expect(step.status).toBe("failed");
    expect(step.error ?? "").toMatch(/reminder24SentAt/);
    expect(step.error ?? "").toMatch(/holds a date/);
    expect(db.updates, "a bad value still reached the database").toHaveLength(0);
  });

  it("refuses a boolean on a date column", async () => {
    const step = await runAction(
      { type: "set-field", field: "dueAt", value: true },
      ctx("WorkItem", { id: "s-1", dueAt: null }),
    );

    expect(step.status).toBe("failed");
    expect(db.updates).toHaveLength(0);
  });
});

describe("non-date columns are untouched by the coercion", () => {
  it('leaves the string "now" alone on a text column', async () => {
    // `Payment.note` is a string. Coercing every "now" everywhere would turn a
    // legitimate note into a timestamp.
    await runAction(
      { type: "set-field", field: "note", value: "now" },
      ctx("Payment", { id: "s-1", note: null }),
    );

    expect(db.updates.at(-1)!.data.note).toBe("now");
  });

  it("leaves an enum value alone", async () => {
    await runAction(
      { type: "set-field", field: "status", value: "no_show" },
      ctx("DemoBooking", { id: "s-1", status: "confirmed" }),
    );

    expect(db.updates.at(-1)!.data.status).toBe("no_show");
  });
});

describe("the allow-list still binds", () => {
  it("refuses a date-looking field that is not writable", async () => {
    // `Payment.paidAt` is money truth synced from Razorpay. Adding date
    // coercion must not have widened what an automation may write.
    const step = await runAction(
      { type: "set-field", field: "paidAt", value: "now" },
      ctx("Payment", { id: "s-1" }),
    );

    expect(step.status).toBe("failed");
    expect(step.error ?? "").toMatch(/not writable/);
    expect(db.updates).toHaveLength(0);
  });
});

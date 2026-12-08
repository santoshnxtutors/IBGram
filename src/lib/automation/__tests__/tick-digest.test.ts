import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The tick is what sends the weekly digest.
 *
 * The digest pass has its own suite; what is tested here is the wiring, and
 * the one property the wiring alone decides: the kill switch stops digests
 * too. Halting automation during an incident and having a few hundred emails
 * go out anyway would make the switch a lie.
 */

const db = vi.hoisted(() => ({
  state: { killSwitch: null as unknown, rules: [] as Array<Record<string, unknown>> },
  automationRule: {
    findMany: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  automationRun: { create: vi.fn(async () => ({ id: "run" })) },
  siteSetting: { findUnique: vi.fn() },
  lead: { findMany: vi.fn(async () => [{ id: "lead-1" }]) },
}));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const engine = vi.hoisted(() => ({ runRule: vi.fn() }));
vi.mock("@/lib/automation/run", () => ({ runRule: engine.runRule }));

const PASS = { due: 3, sent: 3, refused: 0, failed: 0, notes: [] };
const digest = vi.hoisted(() => ({ sendWeeklyDigests: vi.fn() }));
vi.mock("@/lib/notifications/digest", () => ({ sendWeeklyDigests: digest.sendWeeklyDigests }));

const sweeps = vi.hoisted(() => ({ demos: vi.fn(), classes: vi.fn() }));
vi.mock("@/lib/demos/sweep", () => ({ sweepDemoReminders: sweeps.demos }));
vi.mock("@/lib/sessions/class-reminders", () => ({ sweepClassReminders: sweeps.classes }));

// The recorder is transparent here, and the registry's own jobs are spies.
const registry = vi.hoisted(() => ({ run: vi.fn(async (_key: string) => 0) }));
vi.mock("@/lib/platform/jobs", () => ({
  recordJobRun: (_key: string, run: () => Promise<unknown>) => run(),
  jobDefinition: (key: string) => ({ run: () => registry.run(key) }),
}));
vi.mock("@/lib/studio/join", () => ({ endOverdueStudioRooms: vi.fn(async () => 0) }));
vi.mock("@/lib/studio/absent-tutor", () => ({ escalateAbsentTutors: vi.fn(async () => 0) }));
vi.mock("@/app/admin/system/deletions/sweep", () => ({ sweepLapsedTutorDeletions: vi.fn(async () => ({})) }));
vi.mock("@/app/admin/_lib/retention", () => ({ sweepRetention: vi.fn(async () => ({})) }));

const { tick } = await import("../tick");

const RULE = {
  id: "rule-1",
  name: "Unanswered lead",
  trigger: { kind: "schedule", everyMinutes: 60, subject: "Lead" },
  conditions: {},
  actions: [{ type: "notify", title: "Escalate" }],
  enabled: true,
  dryRun: false,
  hourlyCeiling: 100,
  lastRunAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.state.killSwitch = null;
  db.state.rules = [];
  db.automationRule.findMany.mockImplementation(async () => db.state.rules);
  db.siteSetting.findUnique.mockImplementation(async () =>
    db.state.killSwitch === null ? null : { value: db.state.killSwitch },
  );
  engine.runRule.mockResolvedValue({ runId: "run-1", status: "ok", steps: [] });
  digest.sendWeeklyDigests.mockResolvedValue(PASS);
  sweeps.demos.mockResolvedValue({ scanned: 1, sent: [], notified: 0, emailed: 0 });
  sweeps.classes.mockResolvedValue({ scanned: 2, inapp: 0, emails: 0 });
});

describe("tick — the weekly digest", () => {
  it("sends digests on the tick's own clock and inside its deadline, and reports them", async () => {
    const result = await tick();

    expect(digest.sendWeeklyDigests).toHaveBeenCalledTimes(1);
    const { now, deadline } = digest.sendWeeklyDigests.mock.calls[0]![0];
    // One clock for the whole tick, as the rules use: the digest's "this
    // week" must not disagree with the instant the response reports.
    expect(now.toISOString()).toBe(result.at);
    expect(deadline).toBe(now.getTime() + 25_000);
    expect(result.digest).toEqual(PASS);
  });

  it("sends none when the kill switch is on", async () => {
    db.state.killSwitch = { on: true, reason: "incident", at: new Date().toISOString() };

    const result = await tick();

    expect(digest.sendWeeklyDigests).not.toHaveBeenCalled();
    expect(result.digest).toBeNull();
    expect(result.dropped.join(" ")).toMatch(/no digests were sent/);
  });

  it("sends none when the switch is thrown while the rules are running", async () => {
    db.state.rules = [RULE];
    engine.runRule.mockResolvedValue({ runId: "run-1", status: "killed", steps: [] });

    const result = await tick();

    expect(result.killed).toBe(true);
    expect(digest.sendWeeklyDigests).not.toHaveBeenCalled();
    expect(result.digest).toBeNull();
  });
});

describe("tick — demo and class reminders", () => {
  it("runs both sweeps on the tick's clock and reports them", async () => {
    const result = await tick();

    expect(sweeps.demos.mock.calls[0]![0].toISOString()).toBe(result.at);
    expect(sweeps.classes.mock.calls[0]![0].toISOString()).toBe(result.at);
    expect(result.reminders).toEqual({
      demos: { scanned: 1, sent: [], notified: 0, emailed: 0 },
      classes: { scanned: 2, inapp: 0, emails: 0 },
    });
  });

  it("keeps the tick going when a sweep throws", async () => {
    sweeps.demos.mockRejectedValue(new Error("boom"));
    const result = await tick();
    expect(result.reminders?.demos).toBeNull();
    expect(digest.sendWeeklyDigests).toHaveBeenCalledTimes(1);
  });

  it("sends none when the kill switch is on", async () => {
    db.state.killSwitch = { on: true, reason: "incident", at: new Date().toISOString() };
    const result = await tick();
    expect(sweeps.demos).not.toHaveBeenCalled();
    expect(sweeps.classes).not.toHaveBeenCalled();
    expect(result.reminders).toBeNull();
  });
});

describe("tick — the other clocked jobs", () => {
  const ran = () => registry.run.mock.calls.map((call) => call[0]);

  it("runs both the deadline jobs and the automation jobs", async () => {
    await tick();
    expect(ran()).toEqual(expect.arrayContaining(["platform-alerts", "student-alone", "lead-sla", "review-requests"]));
  });

  it("with the kill switch on, keeps deadline jobs and stops the ones that send or change", async () => {
    db.state.killSwitch = { on: true, reason: "incident", at: new Date().toISOString() };
    await tick();
    expect(ran()).toContain("platform-alerts");
    expect(ran()).not.toContain("lead-sla");
    expect(ran()).not.toContain("review-requests");
    expect(ran()).not.toContain("queued-email");
  });
});

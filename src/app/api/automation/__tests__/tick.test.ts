import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The scheduler tick.
 *
 * Two different things are under test here and they need different treatment:
 *
 *   1. **The gate.** Same shared-secret gate as `/api/leads/sweep`, tested the
 *      same way — refuse when unconfigured, 404 on a wrong key, no early exit
 *      on a length mismatch.
 *
 *   2. **The scheduling.** `runRule` is mocked, and that is correct here: the
 *      subject under test is which rules the tick decides to run and how often,
 *      not what a rule does once it runs. The executor has its own suites.
 *
 * What is NOT mocked away is the thing a sloppy mock would hide. The claim that
 * two overlapping ticks cannot double-fire rests entirely on the WHERE clause
 * of one `updateMany`, so the fake `updateMany` below actually EVALUATES that
 * WHERE against a stored row. A stub returning `{ count: 1 }` would pass
 * whether or not the guard existed — which is exactly how `dry-run.test.ts`
 * came to be green while the real executor was unsafe. The kill switch is left
 * real for the same reason: the test reads a `SiteSetting` row through the
 * actual `automationKilled`, so it proves the route consults the switch rather
 * than proving a stub returned true.
 */

const db = vi.hoisted(() => {
  type RuleRow = {
    id: string;
    name: string;
    trigger: unknown;
    conditions: unknown;
    actions: unknown;
    enabled: boolean;
    dryRun: boolean;
    hourlyCeiling: number;
    lastRunAt: Date | null;
  };

  const state = {
    rules: [] as RuleRow[],
    subjects: [] as Array<Record<string, unknown>>,
    /** What `SiteSetting.findUnique` hands back for the kill-switch key. */
    killSwitch: null as unknown,
  };

  return {
    state,

    automationRule: {
      findMany: vi.fn(async (args: { where?: { enabled?: boolean } }) =>
        state.rules
          .filter((row) => args.where?.enabled === undefined || row.enabled === args.where.enabled)
          .map((row) => ({ ...row })),
      ),

      /**
       * A faithful stand-in for the compare-and-set the route relies on.
       *
       * Postgres re-evaluates the WHERE while holding the row lock, so the read
       * and the write are one indivisible step. This function does the same: it
       * tests the guard and applies the update with no `await` between them, so
       * two interleaved callers see the same outcome they would see against a
       * real row — the first gets 1, the second gets 0.
       */
      updateMany: vi.fn(
        async (args: {
          where: {
            id: string;
            enabled?: boolean;
            OR?: Array<{ lastRunAt: null | { lte: Date } }>;
          };
          data: { lastRunAt?: Date };
        }) => {
          const row = state.rules.find((candidate) => candidate.id === args.where.id);
          if (!row) return { count: 0 };
          if (args.where.enabled !== undefined && row.enabled !== args.where.enabled) {
            return { count: 0 };
          }

          if (args.where.OR) {
            const allowsNull = args.where.OR.some((clause) => clause.lastRunAt === null);
            const before = args.where.OR.find(
              (clause): clause is { lastRunAt: { lte: Date } } =>
                clause.lastRunAt !== null && typeof clause.lastRunAt === "object",
            )?.lastRunAt.lte;

            const matches =
              row.lastRunAt === null
                ? allowsNull
                : before !== undefined && row.lastRunAt.getTime() <= before.getTime();
            if (!matches) return { count: 0 };
          }

          if (args.data.lastRunAt !== undefined) row.lastRunAt = args.data.lastRunAt;
          return { count: 1 };
        },
      ),
    },

    // A truncated sweep writes its own run row so the cap is visible in the
    // console rather than only in the HTTP response nobody reads.
    automationRun: {
      create: vi.fn(async () => ({ id: "run-truncation" })),
    },
    siteSetting: {
      findUnique: vi.fn(async () =>
        state.killSwitch === null ? null : { value: state.killSwitch },
      ),
    },

    lead: {
      findMany: vi.fn(async (args: { take: number }) => state.subjects.slice(0, args.take)),
    },

    // The tick also closes overdue classrooms, which it asks for in SQL
    // (`endOverdueStudioRooms`); none are overdue here.
    $queryRaw: vi.fn<(sql: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>>(async () => []),
  };
});

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

/**
 * `RunResult` with `status` widened to `string`.
 *
 * The tests set it to each of the six run statuses in turn, and a mock whose
 * return type was inferred from its happy-path default would make every one of
 * those a type error.
 */
type RunLike = { runId: string | null; status: string; steps: unknown[]; error?: string };

const engine = vi.hoisted(() => ({
  runRule: vi.fn<(...args: unknown[]) => Promise<RunLike>>(async () => ({
    runId: "run-1",
    status: "ok",
    steps: [],
  })),
}));
vi.mock("@/lib/automation/run", () => ({ runRule: engine.runRule }));

// The other clocked jobs have their own suites; here only the rule sweep is
// under test, so the recorder is transparent and the registry is empty.
vi.mock("@/lib/platform/jobs", () => ({
  recordJobRun: (_key: string, run: () => Promise<unknown>) => run(),
  jobDefinition: () => null,
}));
vi.mock("@/app/admin/system/deletions/sweep", () => ({ sweepLapsedTutorDeletions: vi.fn(async () => ({})) }));
vi.mock("@/app/admin/_lib/retention", () => ({ sweepRetention: vi.fn(async () => ({})) }));

const { POST } = await import("../tick/route");

const SECRET = "tick-secret-correct-horse";

/** The route reads `request.nextUrl.searchParams` and one header. */
function request(options: { key?: string; bearer?: string; queryKey?: string } = {}) {
  const url = new URL("http://localhost/api/automation/tick");
  if (options.queryKey !== undefined) url.searchParams.set("key", options.queryKey);
  // `key` is the secret as the cron sends it: a bearer header.
  const bearer = options.bearer ?? options.key;
  return {
    nextUrl: url,
    headers: new Headers(bearer !== undefined ? { authorization: `Bearer ${bearer}` } : {}),
  } as unknown as Parameters<typeof POST>[0];
}

/** Minutes ago, as a Date. */
function ago(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

function scheduleRule(overrides: Partial<{ lastRunAt: Date | null; everyMinutes: number; dryRun: boolean; enabled: boolean }> = {}) {
  return {
    id: "rule-1",
    name: "Unanswered lead — escalate at 2 hours",
    trigger: {
      kind: "schedule",
      everyMinutes: overrides.everyMinutes ?? 60,
      subject: "Lead",
    },
    conditions: {},
    actions: [{ type: "notify", title: "Escalate" }],
    enabled: overrides.enabled ?? true,
    dryRun: overrides.dryRun ?? false,
    hourlyCeiling: 100,
    lastRunAt: overrides.lastRunAt ?? null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  engine.runRule.mockResolvedValue({ runId: "run-1", status: "ok", steps: [] });
  db.state.rules = [];
  db.state.subjects = [{ id: "lead-1" }, { id: "lead-2" }];
  db.state.killSwitch = null;
  process.env.AUTOMATION_TICK_SECRET = SECRET;
});

describe("POST /api/automation/tick — the gate", () => {
  it("is disabled, not open, when no secret is configured", async () => {
    delete process.env.AUTOMATION_TICK_SECRET;
    db.state.rules = [scheduleRule()];

    const response = await POST(request({ key: "anything" }));

    expect(response.status).toBe(503);
    // The decisive assertion: it did not even look at the rules.
    expect(db.automationRule.findMany).not.toHaveBeenCalled();
    expect(engine.runRule).not.toHaveBeenCalled();
  });

  it("answers 404 to a wrong key, so it does not confirm it exists", async () => {
    db.state.rules = [scheduleRule()];

    const response = await POST(request({ key: "wrong" }));

    expect(response.status).toBe(404);
    expect(engine.runRule).not.toHaveBeenCalled();
  });

  it("answers 404 to no key at all", async () => {
    expect((await POST(request())).status).toBe(404);
  });

  it("rejects a key of the right length but the wrong value", async () => {
    const wrong = "x".repeat(SECRET.length);
    expect((await POST(request({ key: wrong }))).status).toBe(404);
  });

  it("refuses the secret in the URL, where access logs would keep it", async () => {
    process.env.AUTOMATION_TICK_SECRET = SECRET;
    expect((await POST(request({ queryKey: SECRET }))).status).toBe(404);
  });

  it("accepts the secret as a bearer token", async () => {
    expect((await POST(request({ bearer: SECRET }))).status).toBe(200);
  });
});

describe("POST /api/automation/tick — overdue classrooms", () => {
  it("asks for them once and closes none, without the sweep failing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await POST(request({ key: SECRET }))).status).toBe(200);

      expect(logged.mock.calls.map(([line]) => line)).not.toContain("[tick] studio-rooms failed:");
      const asked = db.$queryRaw.mock.calls.map(([sql]) => sql.join("?"));
      expect(asked.filter((text) => text.includes(`FROM "StudioRoom"`))).toHaveLength(1);
    } finally {
      logged.mockRestore();
    }
  });
});

describe("POST /api/automation/tick — the kill switch", () => {
  it("halts everything, and does not even load the rules", async () => {
    db.state.killSwitch = { on: true, reason: "incident", at: new Date().toISOString() };
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];

    const response = await POST(request({ key: SECRET }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ ok: true, killed: true, rules: [] });
    expect(payload.dropped.join(" ")).toMatch(/kill switch/i);

    // Halting the WORK, not merely the actions: no rules read, no subjects
    // loaded, no runs attempted, no `lastRunAt` touched.
    expect(db.automationRule.findMany).not.toHaveBeenCalled();
    expect(db.automationRule.updateMany).not.toHaveBeenCalled();
    expect(db.lead.findMany).not.toHaveBeenCalled();
    expect(engine.runRule).not.toHaveBeenCalled();
  });

  it("stops mid-tick when a run comes back killed", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];
    engine.runRule.mockResolvedValue({ runId: "run-1", status: "killed", steps: [] });

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.killed).toBe(true);
    // Two subjects were available; the sweep abandoned the second.
    expect(engine.runRule).toHaveBeenCalledTimes(1);
    expect(payload.rules[0].notes.join(" ")).toMatch(/kill switch was thrown mid-sweep/i);
  });
});

describe("POST /api/automation/tick — intervals", () => {
  it("skips a rule whose interval has not elapsed", async () => {
    db.state.rules = [scheduleRule({ everyMinutes: 60, lastRunAt: ago(10) })];

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.due).toBe(0);
    expect(payload.rules).toEqual([]);
    expect(engine.runRule).not.toHaveBeenCalled();
    // Not even claimed: a rule that is not due must not have its clock moved,
    // or a tick every minute would push a daily rule's next run out forever.
    expect(db.automationRule.updateMany).not.toHaveBeenCalled();
  });

  it("runs a rule whose interval has elapsed, once per subject", async () => {
    db.state.rules = [scheduleRule({ everyMinutes: 60, lastRunAt: ago(120) })];

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(engine.runRule).toHaveBeenCalledTimes(2);
    expect(payload.rules[0]).toMatchObject({
      ruleId: "rule-1",
      considered: 2,
      matched: 2,
      ran: 2,
      skipped: 0,
      failed: 0,
    });

    // The subject is handed over whole, with the rule's own dry-run flag and at
    // hop 0 — the scheduler starts a chain, it is never inside one.
    expect(engine.runRule.mock.calls[0][1]).toMatchObject({
      ruleId: "rule-1",
      subjectType: "Lead",
      subjectId: "lead-1",
      dryRun: false,
      hop: 0,
      parentRunId: null,
    });
  });

  it("runs a rule that has never run before", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: null })];

    await POST(request({ key: SECRET }));

    expect(engine.runRule).toHaveBeenCalledTimes(2);
  });

  it("ignores rules that are not on a schedule", async () => {
    db.state.rules = [
      { ...scheduleRule(), id: "rule-event", trigger: { kind: "event", event: "lead.created" } },
    ];

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.due).toBe(0);
    expect(engine.runRule).not.toHaveBeenCalled();
  });

  it("advances the clock for a dry-run rule too, so it does not fire every tick", async () => {
    // `runRule` does not write `lastRunAt` during a dry run, so the claim is the
    // only thing that can advance it. Claiming only for live rules would have
    // all seven starter rules firing on every single tick.
    db.state.rules = [scheduleRule({ dryRun: true, everyMinutes: 60, lastRunAt: ago(120) })];

    await POST(request({ key: SECRET }));
    expect(engine.runRule).toHaveBeenCalledTimes(2);

    await POST(request({ key: SECRET }));
    expect(engine.runRule).toHaveBeenCalledTimes(2);
  });

  it("steps over an unreadable rule instead of failing the tick", async () => {
    db.state.rules = [
      { ...scheduleRule(), id: "rule-bad", trigger: { kind: "schedule", everyMinutes: 0 } },
      scheduleRule({ lastRunAt: ago(120) }),
    ];

    const response = await POST(request({ key: SECRET }));

    expect(response.status).toBe(200);
    expect(engine.runRule).toHaveBeenCalledTimes(2);
  });
});

describe("POST /api/automation/tick — overlapping ticks", () => {
  it("does not double-fire when two ticks run at once", async () => {
    db.state.rules = [scheduleRule({ everyMinutes: 60, lastRunAt: ago(120) })];

    const [first, second] = await Promise.all([
      POST(request({ key: SECRET })).then((response) => response.json()),
      POST(request({ key: SECRET })).then((response) => response.json()),
    ]);

    // Two subjects, two ticks. Without the guard in the WHERE this is 4.
    expect(engine.runRule).toHaveBeenCalledTimes(2);

    // Exactly one tick swept.
    const summaries = [...first.rules, ...second.rules];
    expect(summaries.filter((summary: { ran: number }) => summary.ran === 2)).toHaveLength(1);

    // The loser reports WHY it swept nothing. It is asserted over a filter
    // rather than a `find` because the two ticks can interleave two ways: the
    // loser either reaches the claim and is refused, or re-reads the rule after
    // the winner has already moved its clock and finds nothing due at all. Both
    // are correct; pinning the test to one of them would make it flaky.
    for (const summary of summaries.filter((entry: { ran: number }) => entry.ran === 0)) {
      expect(summary.considered).toBe(0);
      expect(summary.notes.join(" ")).toMatch(/claimed this interval first/i);
    }
  });

  it("does not re-run a rule on a second, sequential tick", async () => {
    db.state.rules = [scheduleRule({ everyMinutes: 60, lastRunAt: ago(120) })];

    await POST(request({ key: SECRET }));
    const second = await (await POST(request({ key: SECRET }))).json();

    expect(engine.runRule).toHaveBeenCalledTimes(2);
    expect(second.due).toBe(0);
  });

  it("does not claim a rule disabled between the read and the claim", async () => {
    const rule = scheduleRule({ lastRunAt: ago(120) });
    db.state.rules = [rule];

    // A ceiling trip on another rule, or an operator in the console, landing
    // between `findMany` and the claim. The `enabled: true` in the WHERE is
    // what catches it; without it the tick would sweep a disabled rule.
    db.automationRule.findMany.mockImplementationOnce(async () => {
      const snapshot = [{ ...rule }];
      rule.enabled = false;
      return snapshot;
    });

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(db.lead.findMany).not.toHaveBeenCalled();
    expect(engine.runRule).not.toHaveBeenCalled();
    expect(payload.rules[0].notes.join(" ")).toMatch(/disabled after it was loaded/i);
  });
});

describe("POST /api/automation/tick — bounded work", () => {
  it("caps the subjects per rule and says what it left behind", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];
    db.state.subjects = Array.from({ length: 500 }, (_, index) => ({ id: `lead-${index}` }));

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.rules[0].considered).toBe(200);
    expect(engine.runRule).toHaveBeenCalledTimes(200);
    expect(payload.rules[0].notes.join(" ")).toMatch(/newest 200/);

    /**
     * The cap has to be visible where somebody looks.
     *
     * `notes` travels in the HTTP response and is read by whatever cron made
     * the call, which is to say by nobody. The console renders AutomationRun
     * rows, so without this row a truncated sweep is silent: 500 leads means
     * 300 were never swept, while the campaigns page promises it reaches
     * everybody who matches.
     */
    expect(db.automationRun.create).toHaveBeenCalledTimes(1);
    const written = db.automationRun.create.mock.calls[0]![0].data;
    expect(written.status).toBe("skipped");
    expect(written.subjectId).toBeNull();
    expect(JSON.stringify(written.steps)).toMatch(/not considered/);
  });

  it("caps the rules per tick, longest-waiting first, and names the deferred ones", async () => {
    // 25 due rules against a cap of 20. The five left over must be the five most
    // recently run, and they must be named rather than dropped quietly.
    db.state.rules = Array.from({ length: 25 }, (_, index) => ({
      ...scheduleRule({ everyMinutes: 60, lastRunAt: ago(61 + index) }),
      id: `rule-${index}`,
      name: `Rule ${index}`,
    }));
    db.state.subjects = [{ id: "lead-1" }];

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.due).toBe(25);
    expect(payload.rules).toHaveLength(20);
    // Longest-waiting first: rule 24 waited 85 minutes, rule 0 only 61.
    expect(payload.rules[0].name).toBe("Rule 24");

    const deferred = payload.dropped.join(" ");
    expect(deferred).toMatch(/5 due rule\(s\) were left for the next tick/);
    expect(deferred).toMatch(/Rule 0/);
    expect(deferred).not.toMatch(/Rule 24/);
  });
});

describe("POST /api/automation/tick — reporting", () => {
  it("counts a non-matching row as skipped, not as a failure", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];
    engine.runRule.mockResolvedValue({ runId: "run-1", status: "skipped", steps: [] });

    const payload = await (await POST(request({ key: SECRET }))).json();

    expect(payload.rules[0]).toMatchObject({ considered: 2, matched: 0, ran: 0, skipped: 2, failed: 0 });
  });

  it("stops sweeping a rule that crossed its ceiling, and says so", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];
    db.state.subjects = Array.from({ length: 10 }, (_, index) => ({ id: `lead-${index}` }));
    engine.runRule.mockResolvedValue({
      runId: "run-1",
      status: "ceiling",
      steps: [],
      error: "Hourly ceiling of 100 crossed",
    });

    const payload = await (await POST(request({ key: SECRET }))).json();

    // Every remaining row would hit the same ceiling; one run row, not ten.
    expect(engine.runRule).toHaveBeenCalledTimes(1);
    expect(payload.rules[0]).toMatchObject({ matched: 0, ran: 0, failed: 1 });
    expect(payload.rules[0].notes.join(" ")).toMatch(/crossed its hourly ceiling/i);
  });

  it("surfaces a database failure as a 500 rather than a silent success", async () => {
    db.state.rules = [scheduleRule({ lastRunAt: ago(120) })];
    db.automationRule.findMany.mockRejectedValueOnce(new Error("connection terminated"));

    const response = await POST(request({ key: SECRET }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ error: "connection terminated" });
  });
});

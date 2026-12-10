import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * What a macro run does beyond field changes, and where it stops.
 *
 * Its scope is checked against the database for every run, whatever path the
 * targets came by; a job and an ownership land in the row's own transaction;
 * an email goes out only for rows whose change committed, after the run.
 * `runBulk` is replaced by a loop with the same contract (one `apply` per row,
 * a throw fails that row only) so the macro's own logic is what is tested.
 */

const state = vi.hoisted(() => ({
  scopes: [] as Array<{ kind: string; refId: string }>,
  /** Record reach; absent reads as "all". */
  reach: undefined as unknown,
  macro: null as Record<string, unknown> | null,
}));

const db = vi.hoisted(() => ({
  macro: { findUnique: vi.fn(), update: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  contactLead: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  lead: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  workItem: { create: vi.fn() },
  emailTemplate: { findFirst: vi.fn() },
}));
const h = vi.hoisted(() => ({
  sendGuardedEmail: vi.fn(),
  automationBody: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));
vi.mock("@/lib/automation/actions", () => ({
  automationBody: h.automationBody,
  automationTemplateOptions: () => [{ key: "lead.followup", label: "Lead follow-up" }],
}));
vi.mock("../access", () => ({
  getStaffContext: async () => ({ staffId: "staff-1", username: "asha", scopes: state.scopes, reach: state.reach }),
  requireConfirmed: async () => ({ staffId: "staff-1", username: "asha", scopes: state.scopes }),
}));
vi.mock("../audit", () => ({
  mutate: async (input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
}));
vi.mock("../bulk", () => ({
  runBulk: async (input: {
    targets: Array<{ entityType: string; entityId: string }>;
    apply: (tx: unknown, target: { entityType: string; entityId: string }) => Promise<unknown>;
  }) => {
    const rows: Array<Record<string, unknown>> = [];
    for (const target of input.targets) {
      try {
        await input.apply(db, target);
        rows.push({ ...target, status: "ok" });
      } catch (error) {
        rows.push({ ...target, status: "failed", error: (error as Error).message });
      }
    }
    const succeeded = rows.filter((row) => row.status === "ok").length;
    return {
      operationId: "op-1",
      totalRows: rows.length,
      succeeded,
      failed: rows.length - succeeded,
      undoableUntil: new Date("2026-12-15T00:00:00Z"),
      rows,
    };
  },
}));

const { createMacro, runMacro, MAX_EMAIL_ROWS } = await import("../macros");
const { MacroError } = await import("../macro-schema");

const NOW = new Date("2026-12-08T06:00:00.000Z");
const target = (id: string) => ({ entityType: "ContactLead", entityId: id });

function macro(actions: unknown[], scope: { scopeKind: string; scopeRef: string } | null = null) {
  state.macro = {
    id: "m1",
    name: "Take and call",
    surface: "leads",
    actions,
    enabled: true,
    scopeKind: scope?.scopeKind ?? null,
    scopeRef: scope?.scopeRef ?? null,
  };
}

/** The `runBulk` fake does not keep rows, so failures are read back through apply's throws. */
async function run(ids: string[]) {
  return runMacro({ macroId: "m1", targets: ids.map(target), reason: "Working the morning queue", now: NOW });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.scopes = [];
  state.reach = undefined;
  db.lead.findMany.mockResolvedValue([]);
  db.macro.findUnique.mockImplementation(async () => state.macro);
  db.macro.update.mockResolvedValue({});
  db.contactLead.findMany.mockResolvedValue([]);
  db.contactLead.findUnique.mockImplementation(async (args: { where: { id: string } }) => ({
    id: args.where.id,
    status: "new",
    adminNotes: null,
    email: `${args.where.id}@example.com`,
    name: "Riya Shah",
  }));
  db.contactLead.update.mockImplementation(async (args: { where: { id: string } }) => ({ id: args.where.id }));
  db.lead.findUnique.mockResolvedValue({ id: "lead-1", ownerId: "staff-9" });
  db.lead.update.mockResolvedValue({});
  db.workItem.create.mockResolvedValue({ id: "job-1" });
  h.automationBody.mockResolvedValue({ subject: "Following up", html: "<p>Hi</p>", text: "Hi" });
  h.sendGuardedEmail.mockResolvedValue({ ok: true, messageId: "msg-1", status: "sent" });
});

describe("the macro's scope", () => {
  it("changes only rows inside its limit; the rest fail with the reason", async () => {
    macro([{ type: "setField", field: "status", value: "contacted" }], { scopeKind: "city", scopeRef: "gurgaon" });
    db.contactLead.findMany.mockResolvedValue([{ id: "c1" }]);

    const result = await run(["c1", "c2"]);

    expect(result).toMatchObject({ succeeded: 1, failed: 1 });
    expect(db.contactLead.update).toHaveBeenCalledTimes(1);
    expect(db.contactLead.update.mock.calls[0]![0].where).toEqual({ id: "c1" });
    // Asked of the database with the lists' own territory clause.
    const [query] = db.contactLead.findMany.mock.calls[0]!;
    expect(query.where.AND[0]).toEqual({ id: { in: ["c1", "c2"] } });
    expect(JSON.stringify(query.where.AND[1])).toContain("gurgaon");
  });

  it("holds a scoped operator to their own territory too, whichever path the ids came by", async () => {
    macro([{ type: "setField", field: "status", value: "contacted" }]);
    state.scopes = [{ kind: "city", refId: "pune" }];
    db.contactLead.findMany.mockResolvedValue([]);

    const result = await run(["c1"]);

    expect(result).toMatchObject({ succeeded: 0, failed: 1 });
    expect(db.contactLead.update).not.toHaveBeenCalled();
  });

  it("asks nothing extra of an unscoped macro run by an unscoped operator", async () => {
    macro([{ type: "setField", field: "status", value: "contacted" }]);

    await run(["c1"]);

    expect(db.contactLead.findMany).not.toHaveBeenCalled();
    expect(db.contactLead.update).toHaveBeenCalledTimes(1);
  });
});

describe("jobs and ownership", () => {
  it("raises a job owned by the runner and takes the lead, without touching the row's fields", async () => {
    macro([{ type: "createJob", jobType: "call", title: "Call back", dueInMinutes: 60 }, { type: "assignToMe" }]);

    const result = await run(["c1"]);

    expect(result).toMatchObject({ succeeded: 1, failed: 0 });
    expect(db.workItem.create).toHaveBeenCalledWith({
      data: {
        type: "call",
        title: "Call back",
        subjectType: "ContactLead",
        subjectId: "c1",
        leadId: "lead-1",
        assigneeId: "staff-1",
        dueAt: new Date(NOW.getTime() + 60 * 60_000),
      },
      select: { id: true },
    });
    expect(db.lead.findUnique).toHaveBeenCalledWith({
      where: { sourceType_sourceId: { sourceType: "ContactLead", sourceId: "c1" } },
      select: { id: true, ownerId: true },
    });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { ownerId: "staff-1" } });
    expect(db.contactLead.update).not.toHaveBeenCalled();
  });

  it("takes no lead and ties no job to one outside the runner's reach on the demand desk", async () => {
    macro([{ type: "createJob", jobType: "call", title: "Call back", dueInMinutes: 60 }, { type: "assignToMe" }]);
    state.reach = { mode: "own", staffIds: ["staff-1"], teamIds: [] };
    // c1's lead is someone else's: the reach query finds only c2's.
    db.lead.findMany.mockResolvedValue([{ sourceId: "c2" }]);

    expect(await run(["c1", "c2"])).toMatchObject({ succeeded: 1, failed: 1 });
    const [query] = db.lead.findMany.mock.calls[0]!;
    expect(query.where).toEqual({
      AND: [{ sourceType: "ContactLead", sourceId: { in: ["c1", "c2"] } }, { ownerId: { in: ["staff-1"] } }],
    });
    // Only c2 was taken and given a job.
    expect(db.lead.update).toHaveBeenCalledTimes(1);
    expect(db.workItem.create).toHaveBeenCalledTimes(1);
    expect(db.workItem.create.mock.calls[0]![0].data.subjectId).toBe("c2");
  });

  it("fails the row when the enquiry is not on the demand desk, rather than pretending it took it", async () => {
    macro([{ type: "assignToMe" }]);
    db.lead.findUnique.mockResolvedValue(null);

    expect(await run(["c1"])).toMatchObject({ succeeded: 0, failed: 1 });
    expect(db.lead.update).not.toHaveBeenCalled();
  });
});

describe("email", () => {
  it("emails only rows whose change committed, after the run, through the volume guard", async () => {
    macro([
      { type: "setField", field: "status", value: "contacted" },
      { type: "email", templateKey: "lead.followup" },
    ]);
    db.contactLead.findUnique.mockImplementation(async (args: { where: { id: string } }) =>
      args.where.id === "c2"
        ? null
        : { id: args.where.id, status: "new", adminNotes: null, email: "riya@example.com", name: "Riya Shah" },
    );

    const result = await run(["c1", "c2"]);

    expect(result).toMatchObject({ succeeded: 1, failed: 1, emailed: 1, notEmailed: 0 });
    expect(h.automationBody).toHaveBeenCalledWith("lead.followup", "Riya Shah", "riya@example.com");
    expect(h.sendGuardedEmail).toHaveBeenCalledTimes(1);
    expect(h.sendGuardedEmail.mock.calls[0]![0]).toMatchObject({
      eventType: "automation.email",
      templateKey: "lead.followup",
      to: "riya@example.com",
    });
  });

  it("keeps the address out of what undo would write back", async () => {
    macro([
      { type: "setField", field: "status", value: "contacted" },
      { type: "email", templateKey: "lead.followup" },
    ]);
    const captured: unknown[] = [];
    const bulk = await import("../bulk");
    const original = bulk.runBulk;
    vi.spyOn(bulk, "runBulk").mockImplementationOnce(async (input) =>
      original({
        ...input,
        apply: async (tx, row) => {
          const out = await input.apply(tx, row);
          captured.push(out.before);
          return out;
        },
      }),
    );

    await run(["c1"]);

    expect(captured[0]).toEqual({ id: "c1", status: "new", adminNotes: null });
  });

  it("counts a refused send as not sent", async () => {
    macro([{ type: "email", templateKey: "lead.followup" }]);
    h.sendGuardedEmail.mockResolvedValue({ ok: false, status: "throttled", refusal: "per-recipient-hourly" });

    expect(await run(["c1"])).toMatchObject({ emailed: 0, notEmailed: 1 });
  });

  it(`refuses an emailing run over ${50} rows before touching anything`, async () => {
    macro([{ type: "email", templateKey: "lead.followup" }]);
    const ids = Array.from({ length: MAX_EMAIL_ROWS + 1 }, (_, index) => `c${index}`);

    await expect(run(ids)).rejects.toThrow(MacroError);
    expect(db.contactLead.findUnique).not.toHaveBeenCalled();
  });
});

describe("createMacro", () => {
  it("writes the scope it was given, as a slug", async () => {
    db.macro.findFirst.mockResolvedValue(null);
    db.macro.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: "m2",
      usageCount: 0,
      lastUsedAt: null,
      enabled: true,
      ...args.data,
    }));

    await createMacro({
      surfaceKey: "leads",
      name: "Gurgaon follow-up",
      actions: [{ type: "assignToMe" }],
      reason: "Gurgaon desk's morning macro",
      scopeKind: "city",
      scopeRef: "Gurgaon",
    });

    expect(db.macro.create.mock.calls[0]![0].data).toMatchObject({ scopeKind: "city", scopeRef: "gurgaon" });
  });

  it("refuses an email naming a template that does not exist", async () => {
    db.emailTemplate.findFirst.mockResolvedValue(null);

    await expect(
      createMacro({
        surfaceKey: "leads",
        name: "Brochure",
        actions: [{ type: "email", templateKey: "brochure.v2" }],
        reason: "Sending the new brochure",
      }),
    ).rejects.toThrow(/no enabled email template "brochure.v2"/);
    expect(db.macro.create).not.toHaveBeenCalled();
  });

  it("refuses a surface no macro can run on", async () => {
    await expect(
      createMacro({ surfaceKey: "people", name: "Retitle", actions: [{ type: "setField", field: "jobTitle", value: "x" }], reason: "Tidying job titles" }),
    ).rejects.toThrow(/not available/);
  });
});

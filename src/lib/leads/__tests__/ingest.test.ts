import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Ingestion and the breach sweep, against a mocked database.
 *
 * Four properties, none of which the pure routing and SLA suites can reach
 * because they are about persistence, not arithmetic:
 *
 *   1. **Ingestion never throws.** The public site has already accepted the
 *      enquiry and returned 200 by the time this runs. A throw here would turn
 *      a routing problem into a lost customer.
 *   2. **Ingestion is idempotent.** A retried webhook or a double-submit must
 *      not hand one enquiry to a second owner.
 *   3. **An automated assignment is attributed to the RULE, never a person.**
 *      An audit trail naming a human for a decision nobody made is a lie the
 *      next reader has to untangle.
 *   4. **The sweep stamps once.** Running it twice must escalate once.
 */

const db = vi.hoisted(() => ({
  lead: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  routingRule: { findMany: vi.fn() },
  slaPolicy: { findFirst: vi.fn() },
  staffMember: { findMany: vi.fn() },
  auditLog: { create: vi.fn() },
  /**
   * `ingestLead` reads the business-hours setting to decide when the SLA
   * clock starts, and that goes through `readSettings()` ->
   * `prisma.siteSetting.findMany`.
   *
   * This mock was missing, so `db.siteSetting` was `undefined`, the call
   * threw a TypeError, and `ingestLead`'s catch recorded the lead as
   * UNROUTED. Seven assertions about routing and the clock then failed, and
   * — much worse — the three that pass ("never throws", "idempotent") were
   * passing for the wrong reason: they were exercising the error fallback,
   * not the path they name.
   *
   * An empty table is the honest default here: `readSettings` falls back to
   * the built-in business hours, which is what an unconfigured environment
   * actually does.
   */
  siteSetting: { findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { ingestLead, recordFirstResponse } = await import("../ingest");
const { sweepBreaches } = await import("../breach");

/** Wednesday, mid-morning, inside the default business window. */
const NOW = new Date("2026-11-11T10:00:00");

function resetToHappyPath() {
  db.siteSetting.findMany.mockResolvedValue([]);
  db.lead.findUnique.mockResolvedValue(null);
  db.lead.findMany.mockResolvedValue([]);
  db.lead.groupBy.mockResolvedValue([]);
  db.lead.create.mockResolvedValue({ id: "lead-1" });
  db.lead.updateMany.mockResolvedValue({ count: 1 });
  db.routingRule.findMany.mockResolvedValue([
    {
      id: "rule-1",
      name: "Catch all",
      priority: 100,
      enabled: true,
      match: {},
      strategy: "round-robin",
      targetTeamId: null,
      targetStaffId: null,
    },
  ]);
  db.slaPolicy.findFirst.mockResolvedValue({
    id: "sla-1",
    stage: "new",
    minutes: 60,
    businessHoursOnly: true,
    escalateToId: null,
    enabled: true,
  });
  db.staffMember.findMany.mockResolvedValue([
    { id: "staff-a", status: "active", onDutyUntil: null, queuePaused: false, skills: [], memberships: [] },
  ]);
  db.auditLog.create.mockResolvedValue({ id: "audit-1" });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetToHappyPath();
});

describe("ingestLead", () => {
  it("routes a new lead to an available owner and starts the clock", async () => {
    const result = await ingestLead({
      sourceType: "ContactLead",
      sourceId: "cl-1",
      source: "/contact/",
      now: NOW,
    });

    expect(result.created).toBe(true);
    expect(result.ownerId).toBe("staff-a");
    expect(result.ruleId).toBe("rule-1");
    // 10:00 + 60 business minutes on a Wednesday is 11:00.
    expect(result.slaDueAt).toEqual(new Date("2026-11-11T11:00:00"));

    const written = db.lead.create.mock.calls[0]![0].data;
    expect(written).toMatchObject({
      sourceType: "ContactLead",
      sourceId: "cl-1",
      stage: "new",
      ownerId: "staff-a",
      routedByRuleId: "rule-1",
      slaPolicyId: "sla-1",
    });
  });

  it("starts the clock on arrival, not on assignment", async () => {
    // An unrouted lead must still be able to become late. Starting the clock
    // at assignment would let one sit unowned forever without ever being red.
    db.staffMember.findMany.mockResolvedValue([]);
    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-x", now: NOW });

    expect(result.ownerId).toBeNull();
    expect(result.slaDueAt).toEqual(new Date("2026-11-11T11:00:00"));
    expect(db.lead.create.mock.calls[0]![0].data.slaDueAt).toEqual(new Date("2026-11-11T11:00:00"));
  });

  it("is idempotent — a second call does not re-route", async () => {
    db.lead.findUnique.mockResolvedValue({
      id: "lead-existing",
      ownerId: "staff-original",
      routedByRuleId: "rule-1",
      slaDueAt: new Date("2026-11-11T11:00:00"),
    });

    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });

    expect(result.created).toBe(false);
    expect(result.ownerId).toBe("staff-original");
    expect(result.reason).toBe("already ingested");
    // The decisive assertion: nothing was written.
    expect(db.lead.create).not.toHaveBeenCalled();
    expect(db.routingRule.findMany).not.toHaveBeenCalled();
  });

  it("never throws when the database fails", async () => {
    db.routingRule.findMany.mockRejectedValue(new Error("connection terminated"));

    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });

    expect(result.leadId).toBeNull();
    expect(result.ownerId).toBeNull();
    expect(result.reason).toMatch(/ingest failed: connection terminated/);
  });

  it("never throws when the lead row itself cannot be written", async () => {
    db.lead.create.mockRejectedValue(new Error("unique constraint"));
    await expect(ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW })).resolves.toMatchObject({
      leadId: null,
    });
  });

  it("still creates the lead when the audit row fails", async () => {
    // The routing is the product; the record of it matters but must not undo
    // a correctly routed lead.
    db.auditLog.create.mockRejectedValue(new Error("audit table missing"));

    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });

    expect(result.created).toBe(true);
    expect(result.ownerId).toBe("staff-a");
  });

  it("attributes the assignment to the rule, with no actor", async () => {
    await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });

    const audit = db.auditLog.create.mock.calls[0]![0].data;
    expect(audit.actorId).toBeNull();
    expect(audit.action).toBe("lead.routed");
    expect(audit.entityType).toBe("Lead");
    expect(audit.metadata).toMatchObject({ ruleId: "rule-1", ownerId: "staff-a", strategy: "round-robin" });
  });

  it("records an unrouted lead distinctly, so it can be queued for a human", async () => {
    db.staffMember.findMany.mockResolvedValue([]);
    await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });

    const audit = db.auditLog.create.mock.calls[0]![0].data;
    expect(audit.action).toBe("lead.unrouted");
    expect(audit.metadata).toMatchObject({ ownerId: null });
  });

  it("only asks the database for staff who could take work", async () => {
    await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });
    expect(db.staffMember.findMany.mock.calls[0]![0].where).toEqual({ status: "active" });
  });

  it("treats a malformed rule match as a catch-all rather than crashing", async () => {
    // `match` is Json. A rule saved as a string or an array must not take
    // ingestion down with it.
    db.routingRule.findMany.mockResolvedValue([
      { id: "r-bad", name: "Broken", priority: 1, enabled: true, match: "not-an-object", strategy: "round-robin", targetTeamId: null, targetStaffId: null },
    ]);

    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });
    expect(result.ownerId).toBe("staff-a");
  });

  it("leaves the clock unset when no policy is configured", async () => {
    db.slaPolicy.findFirst.mockResolvedValue(null);
    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-1", now: NOW });
    expect(result.slaDueAt).toBeNull();
  });

  it("resumes round-robin from the cursor the newest lead carries", async () => {
    db.staffMember.findMany.mockResolvedValue([
      { id: "a", status: "active", onDutyUntil: null, queuePaused: false, skills: [], memberships: [] },
      { id: "b", status: "active", onDutyUntil: null, queuePaused: false, skills: [], memberships: [] },
    ]);
    // Newest first; the first sighting of a rule is its cursor.
    db.lead.findMany.mockResolvedValue([
      { routedByRuleId: "rule-1", ownerId: "a" },
      { routedByRuleId: "rule-1", ownerId: "b" },
    ]);

    const result = await ingestLead({ sourceType: "ContactLead", sourceId: "cl-2", now: NOW });
    expect(result.ownerId).toBe("b");
  });
});

describe("recordFirstResponse", () => {
  it("stops the clock once and only once", async () => {
    db.lead.updateMany.mockResolvedValue({ count: 1 });
    await expect(recordFirstResponse("lead-1", NOW)).resolves.toBe(true);
    // The guard is in the WHERE, so a second reply cannot move the measured
    // response time.
    expect(db.lead.updateMany.mock.calls[0]![0].where).toEqual({ id: "lead-1", firstResponseAt: null });

    db.lead.updateMany.mockResolvedValue({ count: 0 });
    await expect(recordFirstResponse("lead-1", NOW)).resolves.toBe(false);
  });
});

describe("sweepBreaches", () => {
  const overdue = {
    id: "lead-late",
    ownerId: "staff-a",
    slaDueAt: new Date("2026-11-11T09:00:00"),
    firstResponseAt: null,
    slaBreachedAt: null,
    closedAt: null,
    slaPolicy: { id: "sla-1", stage: "new", minutes: 60, businessHoursOnly: true, escalateToId: "lead-boss", enabled: true },
    owner: { id: "staff-a", memberships: [] },
  };

  it("stamps an overdue lead and escalates to the policy target", async () => {
    db.lead.findMany.mockResolvedValue([overdue]);

    const result = await sweepBreaches(NOW);

    expect(result.breached).toBe(1);
    expect(result.escalated).toBe(1);
    expect(result.leadIds).toEqual(["lead-late"]);
    expect(db.lead.updateMany.mock.calls[0]![0].data).toMatchObject({ slaBreachedAt: NOW, escalatedAt: NOW });
  });

  it("guards the stamp in the WHERE so two sweeps cannot both claim one lead", async () => {
    db.lead.findMany.mockResolvedValue([overdue]);
    await sweepBreaches(NOW);
    expect(db.lead.updateMany.mock.calls[0]![0].where).toEqual({ id: "lead-late", slaBreachedAt: null });
  });

  it("counts nothing when the conditional update loses the race", async () => {
    db.lead.findMany.mockResolvedValue([overdue]);
    db.lead.updateMany.mockResolvedValue({ count: 0 });

    const result = await sweepBreaches(NOW);

    expect(result.breached).toBe(0);
    expect(result.leadIds).toEqual([]);
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("falls back to the owner's team lead when the policy names nobody", async () => {
    db.lead.findMany.mockResolvedValue([
      {
        ...overdue,
        slaPolicy: { ...overdue.slaPolicy, escalateToId: null },
        owner: { id: "staff-a", memberships: [{ team: { leadId: "team-lead-9" } }] },
      },
    ]);

    await sweepBreaches(NOW);
    expect(db.auditLog.create.mock.calls[0]![0].data.metadata).toMatchObject({ escalatedTo: "team-lead-9" });
  });

  it("records an unowned escalation as everyone's problem rather than dropping it", async () => {
    db.lead.findMany.mockResolvedValue([
      { ...overdue, ownerId: null, owner: null, slaPolicy: { ...overdue.slaPolicy, escalateToId: null } },
    ]);

    const result = await sweepBreaches(NOW);

    expect(result.breached).toBe(1);
    expect(result.escalated).toBe(0);
    expect(db.auditLog.create.mock.calls[0]![0].data.metadata).toMatchObject({
      escalatedTo: null,
      escalationScope: "all-leads",
    });
  });

  it("re-filters through the pure predicate, so the query and the rule cannot disagree", async () => {
    // The query returned something answered. The predicate must still reject
    // it — otherwise a `where` drifting from `newlyBreached` silently
    // escalates leads somebody already replied to.
    db.lead.findMany.mockResolvedValue([
      { ...overdue, firstResponseAt: new Date("2026-11-11T08:30:00") },
    ]);

    const result = await sweepBreaches(NOW);

    expect(result.scanned).toBe(1);
    expect(result.breached).toBe(0);
    expect(db.lead.updateMany).not.toHaveBeenCalled();
  });

  it("attributes the breach to no actor", async () => {
    db.lead.findMany.mockResolvedValue([overdue]);
    await sweepBreaches(NOW);

    const audit = db.auditLog.create.mock.calls[0]![0].data;
    expect(audit.actorId).toBeNull();
    expect(audit.action).toBe("lead.sla_breached");
  });

  it("does nothing on an empty queue", async () => {
    db.lead.findMany.mockResolvedValue([]);
    const result = await sweepBreaches(NOW);
    expect(result).toMatchObject({ scanned: 0, breached: 0, escalated: 0 });
  });

  it("stamps the rest of the queue when one lead's write fails", async () => {
    // It runs from the five-minute tick: one bad row must not leave every lead
    // after it unstamped, and the bad one stays unstamped to be retried.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.lead.findMany.mockResolvedValue([
      { ...overdue, id: "lead-bad" },
      { ...overdue, id: "lead-good" },
    ]);
    db.lead.updateMany
      .mockRejectedValueOnce(new Error("deadlock detected"))
      .mockResolvedValueOnce({ count: 1 });

    const result = await sweepBreaches(NOW);

    expect(result).toMatchObject({ breached: 1, failed: 1, leadIds: ["lead-good"] });
    expect(db.lead.updateMany).toHaveBeenCalledTimes(2);
  });

  it("never selects more than one bounded pass", async () => {
    await sweepBreaches(NOW);
    expect(db.lead.findMany.mock.calls[0]![0].take).toBe(500);
  });
});

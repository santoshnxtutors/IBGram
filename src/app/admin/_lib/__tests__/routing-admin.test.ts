import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Validating and storing routing rules.
 *
 * The rules decide where every future enquiry goes, so the failures that
 * matter here are the quiet ones — a rule that saves cleanly and then matches
 * nothing, or matches everything:
 *
 *   1. **A facet that is not allow-listed never reaches the Json column.** The
 *      match object comes from a form, and `__proto__` as a key would read
 *      `Object.prototype` on any plain lookup.
 *   2. **A non-numeric value band is dropped, not stored as NaN.** Every
 *      comparison against NaN is false, so the rule would silently match
 *      nothing while looking correct on the page.
 *   3. **A named rule must name somebody.** Otherwise it claims the lead and
 *      assigns nobody, which reads as the router being broken.
 *   4. **Disabling is not deleting.** A deleted rule leaves dangling ids in
 *      the audit rows that name it as the reason a lead went somewhere.
 */

const db = vi.hoisted(() => ({
  routingRule: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  slaPolicy: { findUnique: vi.fn(), upsert: vi.fn() },
}));

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireCapability: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("../access", () => ({
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
}));

const { cleanMatch, createRule, previewRouting, setRuleEnabled, updateRule, upsertPolicy, RoutingAdminError, STRATEGIES } =
  await import("../routing-admin");

/** Runs the `run` callback so the data handed to Prisma can be asserted. */
function captureMutation() {
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "s1" });
  captureMutation();
  db.routingRule.create.mockResolvedValue({ id: "r1" });
  db.routingRule.update.mockResolvedValue({ id: "r1" });
  db.routingRule.findUnique.mockResolvedValue({ id: "r1", name: "Existing", enabled: true });
  db.slaPolicy.findUnique.mockResolvedValue(null);
  db.slaPolicy.upsert.mockResolvedValue({ id: "p1" });
});

describe("cleanMatch", () => {
  it("keeps only the allow-listed facets", () => {
    const out = cleanMatch({ subject: "Physics", city: "Gurgaon", passwordHash: "x", table: "User" });
    expect(out).toEqual({ subject: "Physics", city: "Gurgaon" });
  });

  it("ignores a prototype key supplied by a form", () => {
    // `input["__proto__"]` on a plain object returns Object.prototype, which is
    // truthy and unserialisable. `Object.hasOwn` is what stops it.
    const out = cleanMatch(JSON.parse('{"__proto__": {"city": "pwned"}, "subject": "Physics"}'));
    expect(out).toEqual({ subject: "Physics" });
    expect(Object.keys(out)).not.toContain("__proto__");
  });

  it("drops blank and absent facets so the rule stays a catch-all", () => {
    expect(cleanMatch({ subject: "", city: null, language: undefined })).toEqual({});
  });

  it("trims whitespace, so a pasted value still matches", () => {
    expect(cleanMatch({ city: "  Gurgaon  " })).toEqual({ city: "Gurgaon" });
  });

  it("keeps a numeric band as a number", () => {
    expect(cleanMatch({ valueMin: "5000", valueMax: 10000 })).toEqual({ valueMin: 5000, valueMax: 10000 });
  });

  it("drops a non-numeric band rather than storing NaN", () => {
    // NaN compares false against everything, so the rule would look right on
    // the page and match nothing at all.
    expect(cleanMatch({ valueMin: "lots" })).toEqual({});
    expect(cleanMatch({ valueMax: "" })).toEqual({});
  });

  it("keeps a zero lower bound, which is a real band and not an absent one", () => {
    expect(cleanMatch({ valueMin: 0 })).toEqual({ valueMin: 0 });
  });
});

describe("createRule", () => {
  it("stores a cleaned rule", async () => {
    await createRule({
      name: "Gurgaon physics",
      priority: 10,
      strategy: "least-loaded",
      match: { subject: "Physics", city: "Gurgaon", nonsense: "x" },
    });

    const data = db.routingRule.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      name: "Gurgaon physics",
      surface: "leads",
      priority: 10,
      strategy: "least-loaded",
      match: { subject: "Physics", city: "Gurgaon" },
    });
  });

  it("requires automation.manage, not a lesser leads capability", async () => {
    await createRule({ name: "A rule", priority: 1, strategy: "least-loaded", match: {} });
    expect(h.requireCapability).toHaveBeenCalledWith("automation.manage");
  });

  it("stores a support rule on the support queue", async () => {
    await createRule({ name: "Support desk", priority: 10, strategy: "round-robin", surface: "support", match: {} });
    expect(db.routingRule.create.mock.calls[0]![0].data).toMatchObject({ surface: "support", match: {} });
  });

  it("refuses a support rule with facets, which would match no support conversation", async () => {
    await expect(
      createRule({ name: "Support", priority: 1, strategy: "least-loaded", surface: "support", match: { city: "Pune" } }),
    ).rejects.toBeInstanceOf(RoutingAdminError);
    expect(db.routingRule.create).not.toHaveBeenCalled();
  });

  it("files an unknown queue under new enquiries, never under a surface nothing reads", async () => {
    await createRule({ name: "A rule", priority: 1, strategy: "least-loaded", surface: "billing", match: {} });
    expect(db.routingRule.create.mock.calls[0]![0].data.surface).toBe("leads");
  });

  it("writes through the audit spine, never straight to Prisma", async () => {
    await createRule({ name: "A rule", priority: 1, strategy: "least-loaded", match: {} });
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "routing_rule.create",
      entityType: "RoutingRule",
    });
  });

  it("refuses an unknown strategy", async () => {
    await expect(
      createRule({ name: "A rule", priority: 1, strategy: "whatever-i-like", match: {} }),
    ).rejects.toBeInstanceOf(RoutingAdminError);
    expect(db.routingRule.create).not.toHaveBeenCalled();
  });

  it("refuses a named rule with nobody named", async () => {
    await expect(
      createRule({ name: "To Asha", priority: 1, strategy: "named", match: {} }),
    ).rejects.toThrow(/needs somebody to name/);
  });

  it("accepts a named rule once somebody is named", async () => {
    await createRule({ name: "To Asha", priority: 1, strategy: "named", match: {}, targetStaffId: "s9" });
    expect(db.routingRule.create.mock.calls[0]![0].data.targetStaffId).toBe("s9");
  });

  it("refuses a nameless rule", async () => {
    await expect(createRule({ name: " ", priority: 1, strategy: "least-loaded", match: {} })).rejects.toThrow(
      /name of at least 2/,
    );
  });

  it("refuses a priority outside the allowed range", async () => {
    for (const priority of [-1, 10_001, Number.NaN]) {
      await expect(
        createRule({ name: "A rule", priority, strategy: "least-loaded", match: {} }),
      ).rejects.toThrow(/Priority must be/);
    }
  });

  it("refuses an inverted value band", async () => {
    // min >= max matches nothing, and a rule that can never fire is worse than
    // no rule: it looks like coverage on the page.
    await expect(
      createRule({
        name: "Band",
        priority: 1,
        strategy: "least-loaded",
        match: { valueMin: 9000, valueMax: 1000 },
      }),
    ).rejects.toThrow(/minimum value must be below/);
  });

  it("offers exactly the four strategies the engine implements", () => {
    // A fifth option on the form would save and then never match in `pickOwner`.
    expect(STRATEGIES.map((s) => s.value).sort()).toEqual(
      ["least-loaded", "named", "round-robin", "skill-match"].sort(),
    );
  });
});

describe("updateRule", () => {
  it("refuses facets on a support rule, as create does", async () => {
    db.routingRule.findUnique.mockResolvedValue({ id: "r1", name: "Support", surface: "support", enabled: true });
    await expect(
      updateRule("r1", { name: "Support", priority: 1, strategy: "least-loaded", match: { subject: "Maths" } }),
    ).rejects.toBeInstanceOf(RoutingAdminError);
    expect(db.routingRule.update).not.toHaveBeenCalled();
  });

  it("still saves facets on a leads rule", async () => {
    db.routingRule.findUnique.mockResolvedValue({ id: "r1", name: "Maths", surface: "leads", enabled: true });
    await updateRule("r1", { name: "Maths", priority: 1, strategy: "least-loaded", match: { subject: "Maths" } });
    expect(db.routingRule.update.mock.calls[0]![0].data.match).toEqual({ subject: "Maths" });
  });
});

describe("setRuleEnabled", () => {
  it("disables rather than deletes", async () => {
    await setRuleEnabled("r1", false);
    expect(db.routingRule.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { enabled: false } });
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({ action: "routing_rule.disable" });
  });

  it("refuses a rule that has gone", async () => {
    db.routingRule.findUnique.mockResolvedValue(null);
    await expect(setRuleEnabled("missing", false)).rejects.toThrow(/no longer exists/);
  });
});

describe("upsertPolicy", () => {
  it("replaces the policy for a stage rather than adding a second", async () => {
    // One clock per stage. Two policies for "new" would make the deadline
    // depend on which row the query happened to return first.
    await upsertPolicy({ name: "New enquiry", stage: "new", minutes: 30, businessHoursOnly: true });
    const call = db.slaPolicy.upsert.mock.calls[0]![0];
    expect(call.where).toEqual({ surface_stage: { surface: "leads", stage: "new" } });
    expect(call.create).toMatchObject({ minutes: 30 });
    expect(call.update).toMatchObject({ minutes: 30 });
  });

  it("refuses a non-positive or absurd duration", async () => {
    for (const minutes of [0, -5, 60 * 24 * 31]) {
      await expect(
        upsertPolicy({ name: "Policy", stage: "new", minutes, businessHoursOnly: true }),
      ).rejects.toThrow(/Minutes must be/);
    }
  });

  it("refuses a policy with no stage", async () => {
    await expect(
      upsertPolicy({ name: "Policy", stage: "  ", minutes: 10, businessHoursOnly: true }),
    ).rejects.toThrow(/Name the stage/);
  });

  it("refuses a later stage, which no clock would ever read", async () => {
    // Ingest stamps only the "new" policy and leaving "new" stops the clock, so
    // a "contacted" policy would save, show in the table, and do nothing.
    await expect(
      upsertPolicy({ name: "Follow-up", stage: "contacted", minutes: 120, businessHoursOnly: true }),
    ).rejects.toThrow(/Only the first response/);
    expect(db.slaPolicy.upsert).not.toHaveBeenCalled();
  });
});

describe("previewRouting", () => {
  it("names the first rule that claims the lead", async () => {
    db.routingRule.findMany.mockResolvedValue([
      { id: "r-specific", name: "Gurgaon", priority: 10, enabled: true, match: { city: "Gurgaon" }, strategy: "named" },
      { id: "r-catch", name: "Catch all", priority: 1000, enabled: true, match: {}, strategy: "least-loaded" },
    ]);

    const result = await previewRouting({ city: "Gurgaon" });
    expect(result).toMatchObject({ ruleId: "r-specific", ruleName: "Gurgaon" });
  });

  it("falls through to the catch-all", async () => {
    db.routingRule.findMany.mockResolvedValue([
      { id: "r-specific", name: "Dubai", priority: 10, enabled: true, match: { city: "Dubai" }, strategy: "named" },
      { id: "r-catch", name: "Catch all", priority: 1000, enabled: true, match: {}, strategy: "least-loaded" },
    ]);

    const result = await previewRouting({ city: "Gurgaon" });
    expect(result.ruleId).toBe("r-catch");
  });

  it("says plainly when nothing would claim it", async () => {
    db.routingRule.findMany.mockResolvedValue([
      { id: "r1", name: "Dubai", priority: 10, enabled: true, match: { city: "Dubai" }, strategy: "named" },
    ]);

    const result = await previewRouting({ city: "Gurgaon" });
    expect(result.ruleId).toBeNull();
    expect(result.ruleName).toMatch(/unassigned/);
  });

  it("writes nothing", async () => {
    db.routingRule.findMany.mockResolvedValue([]);
    await previewRouting({ city: "Gurgaon" });
    expect(h.mutateAs).not.toHaveBeenCalled();
    expect(db.routingRule.create).not.toHaveBeenCalled();
    expect(db.routingRule.update).not.toHaveBeenCalled();
  });
});

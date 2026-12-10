import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Writing and resolving commission rules.
 *
 * A rate is the multiplier on every rupee that passes through the business, so
 * the failures worth guarding are the ones that would change what a tutor is
 * paid without anybody noticing:
 *
 *   1. **A rate reaches the column as a fixed-scale string**, never a float.
 *      "18.5" must store as "18.50"; a number round-tripped through IEEE-754
 *      is a rate nobody can reconcile against a statement afterwards.
 *   2. **A scoped rule must name its scope.** A city rule with no city matches
 *      nothing and silently leaves the global rate in charge.
 *   3. **The preview answers with the same resolver the payout run uses.**
 *      Two copies of the ladder is two answers to "what rate is this?".
 */

const db = vi.hoisted(() => ({
  commissionRule: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
}));

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireCapability: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  requireConfirmed: vi.fn(async () => ({ staffId: "staff-1" })),
  AccessDeniedError: class extends Error {},
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { createCommissionRuleAction, previewCommissionAction, toggleCommissionRuleAction } = await import(
  "../actions"
);

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "rule-global",
    scope: "global",
    refId: null,
    percentage: new Prisma.Decimal("20"),
    flatFee: null,
    appliesTo: "tuition",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    note: "House rate",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "staff-1", username: "asha" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.commissionRule.findMany.mockResolvedValue([rule()]);
  db.commissionRule.findUnique.mockResolvedValue(rule());
  db.commissionRule.create.mockResolvedValue(rule());
  db.commissionRule.update.mockResolvedValue(rule());
});

describe("createCommissionRuleAction", () => {
  it("stores a typed rate as a two-decimal string, not a float", async () => {
    const result = await createCommissionRuleAction(
      form({
        scope: "city",
        refId: "gurgaon",
        percentage: "18.5",
        flatFee: "50",
        appliesTo: "tuition",
        priority: "50",
        effectiveFrom: "2026-11-01",
        enabled: "on",
      }),
    );

    expect(result).toMatchObject({ ok: true });
    expect(db.commissionRule.create.mock.calls[0]![0].data).toMatchObject({
      scope: "city",
      refId: "gurgaon",
      percentage: "18.50",
      flatFee: "50.00",
      priority: 50,
      enabled: true,
    });
  });

  it("refuses a rate that is not a number", async () => {
    const result = await createCommissionRuleAction(
      form({ scope: "global", percentage: "20%", appliesTo: "tuition", priority: "100" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Percentage/);
    expect(db.commissionRule.create).not.toHaveBeenCalled();
  });

  it("refuses a rate over 100%, which would make a tutor owe us for teaching", async () => {
    const result = await createCommissionRuleAction(
      form({ scope: "global", percentage: "120", appliesTo: "tuition", priority: "100" }),
    );
    expect(result).toMatchObject({ ok: false, error: "Percentage must be between 0 and 100." });
  });

  it("refuses a scoped rule with nothing to scope it to", async () => {
    const result = await createCommissionRuleAction(
      form({ scope: "city", refId: "", percentage: "15", appliesTo: "tuition", priority: "50" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/needs the city/);
  });

  it("refuses a global rule that names one city, because it would apply to all of them", async () => {
    const result = await createCommissionRuleAction(
      form({ scope: "global", refId: "gurgaon", percentage: "20", appliesTo: "tuition", priority: "100" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/applies to everyone/);
  });

  it("refuses an end date that is not after the start", async () => {
    const result = await createCommissionRuleAction(
      form({
        scope: "global",
        percentage: "20",
        appliesTo: "tuition",
        priority: "100",
        effectiveFrom: "2026-11-01",
        effectiveTo: "2026-10-01",
      }),
    );
    expect(result).toMatchObject({ ok: false, error: "The end date must be after the start date." });
  });

  it("treats an unchecked 'live' box as off, not as missing", async () => {
    await createCommissionRuleAction(
      form({ scope: "global", percentage: "20", appliesTo: "tuition", priority: "100" }),
    );
    expect(db.commissionRule.create.mock.calls[0]![0].data.enabled).toBe(false);
  });
});

describe("previewCommissionAction", () => {
  it("answers with the rule that would price the earning", async () => {
    // A tutor rule at order 10 beats the global rule at 100.
    db.commissionRule.findMany.mockResolvedValue([
      rule(),
      rule({
        id: "rule-tutor",
        scope: "tutor",
        refId: "tutor-1",
        percentage: new Prisma.Decimal("12.5"),
        priority: 10,
        note: "Negotiated at signing",
      }),
    ]);

    const result = await previewCommissionAction(form({ tutorId: "tutor-1", on: "2026-11-11" }));

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.preview).toMatchObject({
      ruleId: "rule-tutor",
      percentage: "12.50",
      source: "tutor rule",
      isDefault: false,
      // No flat fee on that rule, so null rather than a formatted zero: "12.5%
      // plus ₹0.00" reads as a rule that charges a fee.
      flatFee: null,
    });
  });

  it("falls back to the house default and says so when nothing matches", async () => {
    db.commissionRule.findMany.mockResolvedValue([
      rule({ id: "rule-city", scope: "city", refId: "mumbai" }),
    ]);

    const result = await previewCommissionAction(form({ citySlug: "gurgaon", on: "2026-11-11" }));

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    // DEFAULT_COMMISSION_PERCENTAGE is 20.
    expect(result.preview).toMatchObject({ ruleId: null, percentage: "20.00", isDefault: true });
    expect(result.preview.source).toMatch(/no rule matched/);
  });

  it("resolves as of the date asked about, not today", async () => {
    // The tutor rule only starts in December, so a November earning is still
    // priced by the global rule. Re-pricing history is the bug this prevents.
    db.commissionRule.findMany.mockResolvedValue([
      rule(),
      rule({
        id: "rule-tutor",
        scope: "tutor",
        refId: "tutor-1",
        percentage: new Prisma.Decimal("12.5"),
        priority: 10,
        effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
      }),
    ]);

    const november = await previewCommissionAction(form({ tutorId: "tutor-1", on: "2026-11-11" }));
    const december = await previewCommissionAction(form({ tutorId: "tutor-1", on: "2026-12-11" }));

    expect(november.ok && november.preview.percentage).toBe("20.00");
    expect(december.ok && december.preview.percentage).toBe("12.50");
  });

  it("refuses a date it cannot read", async () => {
    await expect(previewCommissionAction(form({ on: "not-a-date" }))).resolves.toEqual({
      ok: false,
      error: "That is not a date.",
    });
  });
});

describe("toggleCommissionRuleAction", () => {
  it("disables rather than deletes, so a statement citing the rule still resolves", async () => {
    const result = await toggleCommissionRuleAction(form({ id: "rule-global", next: "false" }));
    expect(result).toMatchObject({ ok: true });
    expect(db.commissionRule.update).toHaveBeenCalledWith({
      where: { id: "rule-global" },
      data: { enabled: false },
    });
  });

  it("says which rule is missing rather than throwing", async () => {
    db.commissionRule.findUnique.mockResolvedValue(null);
    await expect(toggleCommissionRuleAction(form({ id: "gone", next: "true" }))).resolves.toEqual({
      ok: false,
      error: "That rule no longer exists.",
    });
  });
});

describe("previewCommissionAction's gate", () => {
  it("asks for money.view, because the answer is a rate", async () => {
    db.commissionRule.findMany.mockResolvedValue([rule()]);
    await previewCommissionAction(form({ on: "2026-11-11" }));
    expect(h.requireCapability).toHaveBeenCalledWith("money.view");
  });

  it("answers a refusal with a sentence, and resolves nothing", async () => {
    h.requireCapability.mockRejectedValueOnce(Object.assign(new Error("not found"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    const result = await previewCommissionAction(form({ on: "2026-11-11" }));
    expect(result).toEqual({ ok: false, error: "You do not have access to change commission rules." });
    expect(db.commissionRule.findMany).not.toHaveBeenCalled();
  });
});

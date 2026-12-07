import { describe, expect, it } from "vitest";

/**
 * The money stack against the REAL database — read-only.
 *
 * The unit suites prove the arithmetic with hand-built fixtures. What they
 * cannot prove is that the rows actually in the database have the shape the
 * engine expects: `percentage` and every amount are Postgres `numeric`, which
 * Prisma hands back as `Decimal`, and a column that silently arrives as a
 * JavaScript number would reintroduce exactly the float error this phase
 * exists to prevent.
 *
 * It also checks the two configuration facts that make the difference between
 * a working ledger and a decorative one: that a commission rule exists, and
 * that nothing already written to `LedgerEntry` fails to balance.
 *
 * Every query here is a read. Nothing is created, updated or deleted.
 *
 * Opt-in: skipped unless MONEY_LIVE_CHECK=1, because a suite that reaches a
 * production database on every run is a suite people learn to skip.
 */

const ENABLED = process.env.MONEY_LIVE_CHECK === "1";

describe.skipIf(!ENABLED)("the money stack against the live database", () => {
  it("hands back Decimals, not numbers, for every money column", async () => {
    const { Prisma, PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient();

    // A column that arrives as a number has already lost precision by the
    // time any of our code sees it, and no amount of Decimal arithmetic
    // afterwards can recover it.
    const payment = await prisma.payment.findFirst({ select: { amount: true } });
    if (payment) expect(payment.amount).toBeInstanceOf(Prisma.Decimal);

    const rule = await prisma.commissionRule.findFirst({ select: { percentage: true } });
    if (rule) expect(rule.percentage).toBeInstanceOf(Prisma.Decimal);

    await prisma.$disconnect();
  });

  it("has a commission rule, or 20% is taken from a constant nobody can see", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient();

    const rules = await prisma.commissionRule.findMany({ where: { enabled: true } });
    expect(
      rules.length,
      "no enabled commission rule: the rate is correct but invisible and undateable",
    ).toBeGreaterThan(0);

    // And at least one of them must be the catch-all, or an earning matching
    // no specific rule falls through to the hardcoded default.
    const catchAll = rules.filter((rule) => rule.scope === "global");
    expect(catchAll.length, "no global rule: specific earnings only").toBeGreaterThan(0);

    await prisma.$disconnect();
  });

  it("resolves a real rule to a real rate through the real resolver", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const { resolveCommission } = await import("../commission");
    const prisma = new PrismaClient();

    const rows = await prisma.commissionRule.findMany({ where: { enabled: true } });
    const resolved = resolveCommission(
      rows.map((row) => ({
        id: row.id,
        scope: row.scope,
        refId: row.refId,
        percentage: row.percentage,
        flatFee: row.flatFee,
        appliesTo: row.appliesTo,
        priority: row.priority,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        enabled: row.enabled,
      })),
      { tutorId: "whoever", citySlug: "gurgaon", subject: "Physics", on: new Date() },
    );

    // A real row matched, not the hardcoded fallback.
    expect(resolved.ruleId, `fell through to the default: ${resolved.source}`).not.toBeNull();
    expect(resolved.percentage.greaterThan(0)).toBe(true);
    expect(resolved.percentage.lessThanOrEqualTo(100)).toBe(true);

    await prisma.$disconnect();
  });

  it("has a ledger in which every transaction balances", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const { unbalancedGroups } = await import("../ledger");
    const prisma = new PrismaClient();

    // The audit the double-entry design exists to support. An empty ledger
    // passes trivially and that is correct — nothing has been posted yet.
    const entries = await prisma.ledgerEntry.findMany({
      select: { txnId: true, debit: true, credit: true },
      take: 10_000,
    });

    const problems = unbalancedGroups(entries);
    expect(
      problems.map((p) => `${p.txnId} off by ${p.difference.toFixed(2)}`),
      "a ledger group does not balance",
    ).toEqual([]);

    await prisma.$disconnect();
  });

  it("has no payment pointing at a tutor that no longer exists", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient();

    // The foreign key added in this phase makes this impossible going
    // forward; this asserts the historic row that blocked the migration was
    // genuinely cleaned up rather than the constraint being dropped.
    const orphans = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM "Payment" p
       WHERE p."tutorId" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "Tutor" t WHERE t.id = p."tutorId")`,
    );
    expect(Number(orphans[0]?.n ?? 0)).toBe(0);

    await prisma.$disconnect();
  });
});

import { describe, expect, it } from "vitest";

/**
 * The routing decision, against the REAL database — read-only.
 *
 * The unit suites prove the arithmetic with hand-built fixtures. What they
 * cannot prove is that the rows actually in the database have the shape the
 * engine expects: `match` is a Json column, `strategy` is a free string, and
 * `skills` is a Postgres array. A rule saved by hand, or seeded by a
 * migration, can be perfectly valid SQL and still route nothing.
 *
 * So this loads the live rules and the live staff and runs the real
 * `pickOwner` over them. It creates nothing, updates nothing and deletes
 * nothing — every query here is a read.
 *
 * Opt-in: skipped unless LEADS_LIVE_CHECK=1, because a suite that reaches a
 * production database on every run is a suite people learn to skip.
 */

const ENABLED = process.env.LEADS_LIVE_CHECK === "1";

describe.skipIf(!ENABLED)("routing against the live database", () => {
  it("has at least one enabled rule, or every lead arrives unassigned", async () => {
    const { prisma } = await import("@/lib/db");
    const rules = await prisma.routingRule.findMany({ where: { surface: "leads", enabled: true } });
    expect(rules.length, "no enabled routing rule: every lead would be unowned").toBeGreaterThan(0);
    await prisma.$disconnect();
  });

  it("routes a realistic enquiry to a real, available person", async () => {
    const { prisma } = await import("@/lib/db");
    const { pickOwner } = await import("../routing");

    const [ruleRows, staffRows, openCounts] = await Promise.all([
      prisma.routingRule.findMany({
        where: { surface: "leads", enabled: true },
        orderBy: [{ priority: "asc" }, { id: "asc" }],
      }),
      prisma.staffMember.findMany({
        where: { status: "active" },
        select: {
          id: true,
          status: true,
          onDutyUntil: true,
          queuePaused: true,
          skills: true,
          memberships: { select: { teamId: true } },
        },
      }),
      prisma.lead.groupBy({
        by: ["ownerId"],
        where: { closedAt: null, ownerId: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const load: Record<string, number> = {};
    for (const row of openCounts) if (row.ownerId) load[row.ownerId] = row._count._all;

    const decision = pickOwner({
      rules: ruleRows.map((row) => ({
        id: row.id,
        name: row.name,
        priority: row.priority,
        enabled: row.enabled,
        match:
          row.match && typeof row.match === "object" && !Array.isArray(row.match)
            ? (row.match as Record<string, never>)
            : {},
        strategy: row.strategy as "round-robin",
        targetTeamId: row.targetTeamId,
        targetStaffId: row.targetStaffId,
      })),
      candidates: staffRows.map((row) => ({
        id: row.id,
        status: row.status,
        onDutyUntil: row.onDutyUntil,
        queuePaused: row.queuePaused,
        skills: row.skills,
        teamIds: row.memberships.map((m) => m.teamId),
      })),
      lead: { subject: "Physics", curriculum: "IB", city: "Gurgaon" },
      load,
      now: new Date(),
    });

    // A rule must have matched. The seeded catch-all has an empty `match`, so
    // a miss here means the Json column is not arriving as an object.
    expect(decision.ruleId, `no rule matched: ${decision.reason}`).not.toBeNull();

    // And it must have landed on somebody who really exists and really can
    // take work — the whole point of the availability filter.
    expect(decision.ownerId, `unassigned: ${decision.reason}`).not.toBeNull();
    const chosen = staffRows.find((row) => row.id === decision.ownerId);
    expect(chosen, "routed to an id that is not in the active staff set").toBeDefined();
    expect(chosen!.status).toBe("active");
    expect(chosen!.queuePaused).toBe(false);

    await prisma.$disconnect();
  });

  it("has an enabled SLA policy for the first stage, or nothing ever breaches", async () => {
    const { prisma } = await import("@/lib/db");
    const { dueAt } = await import("../sla");

    const policy = await prisma.slaPolicy.findFirst({
      where: { surface: "leads", stage: "new", enabled: true },
    });
    expect(policy, "no enabled policy for stage 'new': no lead would ever be late").not.toBeNull();

    // And it must produce a deadline in the future from now.
    const deadline = dueAt(
      {
        id: policy!.id,
        stage: policy!.stage,
        minutes: policy!.minutes,
        businessHoursOnly: policy!.businessHoursOnly,
        escalateToId: policy!.escalateToId,
        enabled: policy!.enabled,
      },
      new Date(),
    );
    expect(deadline).not.toBeNull();
    expect(deadline!.getTime()).toBeGreaterThan(Date.now());

    await prisma.$disconnect();
  });
});

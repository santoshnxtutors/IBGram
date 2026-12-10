/**
 * The access hierarchy against a real Postgres.
 *
 * Collected only by `vitest.integration.config.ts`, and only with
 * TEST_DATABASE_URL set (`scripts/test-db/guard.ts` refuses anything that
 * could be production). The unit tests mock Prisma, so they cannot catch what
 * only a database does:
 *
 *   - the phase17 SQL itself: does it run, twice, on a schema `prisma db push`
 *     built, and does its audit trigger refuse what it should and nothing else;
 *   - the record-reach filters: Prisma accepts the `where` shapes and they
 *     return exactly the right leads and work items for own / team / all;
 *   - the hierarchy checks reading the real reporting tree;
 *   - access changes writing their audit row in the same transaction.
 *
 * Everything this file creates is tagged with one run id and removed in
 * afterAll. The migration test runs inside a transaction that is rolled back,
 * so the shared test database is left exactly as it was found.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { StaffContext } from "../access";

/** Who `mutate()` attributes the change to: set per test. */
const actorBox: { ctx: StaffContext | null } = { ctx: null };

vi.mock("../access", async (importOriginal) => {
  const real = await importOriginal<typeof import("../access")>();
  return { ...real, getStaffContext: async () => actorBox.ctx };
});

const { prisma } = await import("@/lib/db");
const { scopeWhere, withScope } = await import("../scope");
const { CAPABILITIES, DEFAULT_ROLES } = await import("../capabilities");
const staff = await import("../staff");

/**
 * The migration runner's own splitter, lifted from its source rather than
 * imported: `migrate-all.mjs` loads `.env` (production) at module scope.
 */
function loadSplitter(): (sql: string) => string[] {
  const source = readFileSync(path.join(process.cwd(), "scripts", "migrate-all.mjs"), "utf8");
  const start = source.indexOf("export function statements(sql)");
  const end = source.indexOf("const DESTRUCTIVE");
  if (start < 0 || end < start) throw new Error("migrate-all.mjs: statements() moved; update this test.");
  const body = source.slice(start, end).replace(/^export /, "");
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function(`${body}; return statements;`)() as (sql: string) => string[];
}

const run = randomUUID().slice(0, 8);
const tag = (name: string) => `itest-${run}-${name}`;

type Made = { staffId: string; userId: string };
const made: Record<string, Made> = {};
const leadIds: Record<string, string> = {};
const workIds: Record<string, string> = {};
let teamId = "";
let roleId = "";
let financeRoleId = "";

async function person(key: string, level: StaffContext["level"], reportsTo?: string): Promise<Made> {
  const user = await prisma.user.create({
    data: { email: `${tag(key)}@example.test`, username: tag(key), passwordHash: "x", status: "active" },
    select: { id: true },
  });
  const row = await prisma.staffMember.create({
    data: { userId: user.id, level, status: "active", reportsToId: reportsTo ? made[reportsTo]!.staffId : null },
    select: { id: true },
  });
  made[key] = { staffId: row.id, userId: user.id };
  return made[key]!;
}

function ctxFor(key: string, level: StaffContext["level"], capabilities: string[], reach: StaffContext["reach"]): StaffContext {
  return {
    staffId: made[key]!.staffId,
    userId: made[key]!.userId,
    username: tag(key),
    email: null,
    level,
    capabilities: new Set(capabilities) as StaffContext["capabilities"],
    scopes: [],
    roleId: null,
    roleName: null,
    reach,
    impersonating: null,
    ip: null,
    userAgent: null,
    requestId: null,
  };
}

const ALL_REACH = { mode: "all" as const, staffIds: [], teamIds: [] };

beforeAll(async () => {
  // L0 ─┬─ L1
  //     └─ L2 (manager) ── L3 "mine"   (reports to the L2)
  //        L3 "other"                    (reports to nobody; on the L2's team)
  //        L3 "stranger"                 (no link to the L2 at all)
  //        legacy viewer                 (phase17 gives it Read only, keeps the level)
  await person("owner", "owner");
  await person("lead", "lead", "owner");
  await person("manager", "manager", "owner");
  await person("mine", "operator", "manager");
  await person("other", "operator");
  await person("stranger", "operator");
  await person("viewer", "viewer");

  teamId = (await prisma.team.create({ data: { name: tag("team"), leadId: made.manager!.staffId }, select: { id: true } })).id;
  await prisma.teamMember.create({ data: { teamId, staffId: made.other!.staffId } });

  roleId = (
    await prisma.accessRole.create({
      data: { name: tag("role"), capabilities: ["people.view", "leads.view", "leads.manage"] },
      select: { id: true },
    })
  ).id;
  financeRoleId = (
    await prisma.accessRole.create({
      data: { name: tag("finance"), capabilities: ["people.view", "money.view"] },
      select: { id: true },
    })
  ).id;

  const lead = async (key: string, data: { ownerId: string | null; teamId?: string | null }) => {
    leadIds[key] = (
      await prisma.lead.create({ data: { sourceType: "itest", sourceId: tag(`lead-${key}`), ...data }, select: { id: true } })
    ).id;
  };
  await lead("mine", { ownerId: made.mine!.staffId });
  await lead("other", { ownerId: made.other!.staffId });
  await lead("stranger", { ownerId: made.stranger!.staffId });
  await lead("routed", { ownerId: null, teamId });
  await lead("unassigned", { ownerId: null });

  const work = async (key: string, assigneeId: string | null) => {
    workIds[key] = (
      await prisma.workItem.create({ data: { type: "followup", title: tag(`work-${key}`), assigneeId }, select: { id: true } })
    ).id;
  };
  await work("mine", made.mine!.staffId);
  await work("other", made.other!.staffId);
  await work("stranger", made.stranger!.staffId);
  await work("unassigned", null);
});

afterAll(async () => {
  const staffIds = Object.values(made).map((m) => m.staffId);
  const userIds = Object.values(made).map((m) => m.userId);
  // Each step on its own, roles first: CI starts the e2e server on this same
  // database right after this suite, and any AccessRole row left behind flips
  // the app into post-migration mode (role pickers, record reach, blocks) on a
  // database that never had the roles seeded. (On a database with phase17 applied, the access audit rows are
  // final: that is the trigger working, so their step may fail.)
  const steps = [
    () => prisma.accessRole.deleteMany({ where: { id: { in: [roleId, financeRoleId] } } }),
    () => prisma.workItem.deleteMany({ where: { id: { in: Object.values(workIds) } } }),
    () => prisma.lead.deleteMany({ where: { id: { in: Object.values(leadIds) } } }),
    () => prisma.team.deleteMany({ where: { id: teamId } }),
    () => prisma.auditLog.deleteMany({ where: { entityId: { in: staffIds } } }),
    () => prisma.staffMember.deleteMany({ where: { id: { in: staffIds } } }),
    () => prisma.user.deleteMany({ where: { id: { in: userIds } } }),
  ];
  for (const step of steps) await step().catch(() => undefined);
});

const ids = (rows: Array<{ id: string }>) => new Set(rows.map((r) => r.id));
const ourLeads = () => ({ id: { in: Object.values(leadIds) } });
const ourWork = () => ({ id: { in: Object.values(workIds) } });

describe("record reach against real rows", () => {
  it("own: only the leads and work assigned to them", async () => {
    const viewer = ctxFor("mine", "operator", ["leads.view"], { mode: "own", staffIds: [made.mine!.staffId], teamIds: [] });
    const leads = await prisma.lead.findMany({ where: withScope(ourLeads(), scopeWhere(viewer, "demand")), select: { id: true } });
    expect(ids(leads)).toEqual(new Set([leadIds.mine]));
    const work = await prisma.workItem.findMany({ where: withScope(ourWork(), scopeWhere(viewer, "work")), select: { id: true } });
    expect(ids(work)).toEqual(new Set([workIds.mine]));
  });

  it("team: their line, their team's members, and leads routed to their team", async () => {
    const viewer = ctxFor("manager", "manager", ["leads.view"], {
      mode: "team",
      staffIds: [made.manager!.staffId, made.mine!.staffId, made.other!.staffId],
      teamIds: [teamId],
    });
    const leads = await prisma.lead.findMany({ where: withScope(ourLeads(), scopeWhere(viewer, "demand")), select: { id: true } });
    expect(ids(leads)).toEqual(new Set([leadIds.mine, leadIds.other, leadIds.routed]));
    const work = await prisma.workItem.findMany({ where: withScope(ourWork(), scopeWhere(viewer, "work")), select: { id: true } });
    expect(ids(work)).toEqual(new Set([workIds.mine, workIds.other]));
  });

  it("all: every lead and work item, unassigned included", async () => {
    const viewer = ctxFor("lead", "lead", ["leads.view"], ALL_REACH);
    const leads = await prisma.lead.findMany({ where: withScope(ourLeads(), scopeWhere(viewer, "demand")), select: { id: true } });
    expect(leads).toHaveLength(Object.keys(leadIds).length);
    const work = await prisma.workItem.findMany({ where: withScope(ourWork(), scopeWhere(viewer, "work")), select: { id: true } });
    expect(work).toHaveLength(Object.keys(workIds).length);
  });
});

describe("the hierarchy, reading the real reporting tree", () => {
  const actor = (key: string, level: StaffContext["level"], capabilities: readonly string[] = CAPABILITIES) => ({
    staffId: made[key]!.staffId,
    level,
    capabilities: new Set(capabilities) as StaffContext["capabilities"],
  });

  it("an L2 manages their reporting line and the team they lead, nobody else", async () => {
    const manager = actor("manager", "manager");
    await expect(staff.assertMayManage(manager, made.mine!.staffId)).resolves.toBeTruthy();
    await expect(staff.assertMayManage(manager, made.other!.staffId)).resolves.toBeTruthy();
    await expect(staff.assertMayManage(manager, made.stranger!.staffId)).rejects.toThrow(/own team/);
    await expect(staff.assertMayManage(manager, made.lead!.staffId)).rejects.toThrow(/below your own level/);
  });

  it("nobody manages themselves, an L0 included", async () => {
    await expect(staff.assertMayManage(actor("owner", "owner"), made.owner!.staffId)).rejects.toThrow(/your own access/);
  });

  it("an L1 cannot give a finance role; an L0 can give a role, audited in the same write", async () => {
    actorBox.ctx = ctxFor("lead", "lead", [...CAPABILITIES], ALL_REACH);
    await expect(
      staff.setStaffRole({ staffId: made.mine!.staffId, roleId: financeRoleId, actor: actor("lead", "lead"), reason: "itest: finance by L1" }),
    ).rejects.toThrow(/Super Admin/);

    actorBox.ctx = ctxFor("owner", "owner", [...CAPABILITIES], ALL_REACH);
    await staff.setStaffRole({ staffId: made.mine!.staffId, roleId, actor: actor("owner", "owner"), reason: "itest: role by L0" });

    const audit = await prisma.auditLog.findFirst({
      where: { action: "staff.role", entityId: made.mine!.staffId },
      orderBy: { createdAt: "desc" },
      select: { metadata: true, actorId: true },
    });
    expect((audit?.metadata as { reason?: string } | null)?.reason).toBe("itest: role by L0");
    expect(audit?.actorId).toBe(made.owner!.userId);

    const summary = await staff.getStaff(made.mine!.staffId);
    expect(summary?.roleName).toBe(tag("role"));
    expect([...(summary?.capabilities ?? [])].sort()).toEqual(["leads.manage", "leads.view", "people.view"]);
  });

  it("a block beats the role, and lifting it needs the right to give it", async () => {
    const caps = ["access.manage", "leads.view"];
    actorBox.ctx = ctxFor("manager", "manager", caps, ALL_REACH);
    const manager = actor("manager", "manager", caps);
    await staff.grantCapability({
      staffId: made.mine!.staffId,
      capability: "leads.manage",
      effect: "deny",
      reason: "itest: block",
      grantedBy: tag("manager"),
      actor: manager,
    });
    const blocked = await staff.getStaff(made.mine!.staffId);
    expect(blocked?.capabilities).not.toContain("leads.manage");
    expect(blocked?.denied).toContain("leads.manage");

    // The manager does not hold leads.manage, so lifting the block (which
    // would hand it back) is refused.
    await expect(
      staff.revokeCapability({ staffId: made.mine!.staffId, capability: "leads.manage", actor: manager, reason: "itest: lift" }),
    ).rejects.toThrow(/hold yourself/);
  });
});

describe("the phase17 migration on a pushed schema", () => {
  const file = path.join(process.cwd(), "database", "migrations", "phase17", "001-access-hierarchy.sql");

  it("applies cleanly twice, backfills roles, and its trigger guards access audit rows only", async () => {
    const parts = loadSplitter()(readFileSync(file, "utf8"));
    const ROLLBACK = new Error("rollback");

    await expect(
      prisma.$transaction(
        async (tx) => {
          for (let pass = 0; pass < 2; pass++) for (const statement of parts) await tx.$executeRawUnsafe(statement);

          const seeded = await tx.accessRole.findMany({
            where: { id: { in: DEFAULT_ROLES.map((r) => r.id) } },
            select: { id: true, capabilities: true },
          });
          expect(seeded).toHaveLength(DEFAULT_ROLES.length);
          for (const role of DEFAULT_ROLES) {
            expect([...(seeded.find((s) => s.id === role.id)?.capabilities ?? [])].sort()).toEqual([...role.capabilities].sort());
          }

          const after = await tx.staffMember.findMany({
            where: { id: { in: [made.owner!.staffId, made.lead!.staffId, made.viewer!.staffId, made.mine!.staffId] } },
            select: { id: true, level: true, roleId: true },
          });
          const byId = (key: string) => after.find((row) => row.id === made[key]!.staffId);
          expect(byId("owner")?.roleId).toBeNull(); // L0 holds everything; no role
          expect(byId("lead")?.roleId).toBe("role_senior_admin");
          expect(byId("viewer")).toMatchObject({ level: "viewer", roleId: "role_read_only" }); // level untouched: old code still serves
          expect(byId("mine")?.roleId).toBe(roleId); // a role already given is kept

          const access = await tx.auditLog.create({
            data: { action: "staff.level", entityType: "StaffMember", entityId: made.lead!.staffId, actorId: made.owner!.userId },
            select: { id: true },
          });
          const other = await tx.auditLog.create({
            data: { action: "tutor.edit", entityType: "Tutor", entityId: tag("tutor") },
            select: { id: true },
          });
          // A row about anything else can still be changed (erasure redacts them).
          await tx.auditLog.update({ where: { id: other.id }, data: { metadata: { redacted: true } } });
          // The one change let through on an access row: the actor link nulled
          // when that user is deleted (the foreign key's ON DELETE SET NULL).
          await tx.auditLog.update({ where: { id: access.id }, data: { actorId: null } });

          await tx.$executeRawUnsafe("SAVEPOINT forbidden_update");
          await expect(tx.auditLog.update({ where: { id: access.id }, data: { action: "staff.rewritten" } })).rejects.toThrow(
            /cannot be changed or deleted/,
          );
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT forbidden_update");
          await expect(tx.auditLog.delete({ where: { id: access.id } })).rejects.toThrow(/cannot be changed or deleted/);
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT forbidden_update");

          throw ROLLBACK;
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBe(ROLLBACK);

    // Rolled back: nothing the migration did stayed behind.
    const viewer = await prisma.staffMember.findUnique({ where: { id: made.viewer!.staffId }, select: { level: true, roleId: true } });
    expect(viewer).toEqual({ level: "viewer", roleId: null });
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Teams widen record reach: a lead with "team" reach sees every member's
 * records. So below L1, making someone a lead or adding a member must stay
 * inside the people the actor manages, or a manager could hand a junior a view
 * of records the manager cannot reach. Also: creating a role hands its id back.
 */

type Ctx = { staffId: string; username: string; level: string; capabilities: Set<string>; reach: { mode: string; staffIds: string[]; teamIds: string[] } };

const h = vi.hoisted(() => ({
  ctx: null as unknown as Ctx,
  staff: [] as Array<{ id: string; level: string; reportsToId: string | null; status: string }>,
  teams: new Map<string, { leadId: string | null; members: string[] }>(),
  audits: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  requireConfirmed: async () => h.ctx,
  requireCapability: async () => h.ctx,
}));
vi.mock("../audit", () => ({
  mutate: async (input: { action: string; run: (tx: unknown) => Promise<unknown> }) => {
    h.audits.push(input.action);
    return input.run({
      staffMember: { findUnique: async () => ({ status: "active" }) },
      team: { update: async () => ({}) },
      teamMember: { findFirst: async () => null, create: async () => ({}) },
      accessRole: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: "role_night",
          isSystem: false,
          archivedAt: null,
          updatedAt: new Date(),
          ...data,
        }),
      },
    });
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: { findMany: async () => h.staff },
    team: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const team = h.teams.get(where.id);
        return team ? { leadId: team.leadId } : null;
      },
    },
    teamMember: {
      // Either "members of teams this person leads" (managedTeam) or "members of this team".
      findMany: async ({ where }: { where: { teamId?: string; team?: { leadId: string } } }) =>
        [...h.teams]
          .filter(([id, team]) => (where.teamId ? id === where.teamId : team.leadId === where.team!.leadId))
          .flatMap(([, team]) => team.members.map((staffId) => ({ staffId }))),
    },
    accessRole: { findFirst: async () => null },
  },
}));

const { CAPABILITIES } = await import("../capabilities");
const { addTeamMemberAction, createRoleAction, setTeamLeadAction } = await import("../staff-actions");

const ctx = (staffId: string, level: string): Ctx => ({
  staffId,
  username: staffId,
  level,
  capabilities: new Set(CAPABILITIES),
  reach: { mode: "all", staffIds: [staffId], teamIds: [] },
});
const OWNER = ctx("s-owner", "owner");
const LEAD = ctx("s-lead", "lead");
const MANAGER = ctx("s-mgr", "manager");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ reason: "Reshaping the Gurgaon desk", ...fields })) data.set(key, value);
  return data;
}

beforeEach(() => {
  /**
   *   s-owner (L0)
   *   └─ s-lead (L1)
   *      ├─ s-mgr (L2) ── s-op, s-op2 (L3)
   *      ├─ s-mgr2 (L2)
   *      └─ s-out (L3)       nobody s-mgr manages
   */
  h.staff = [
    { id: "s-owner", level: "owner", reportsToId: null, status: "active" },
    { id: "s-lead", level: "lead", reportsToId: "s-owner", status: "active" },
    { id: "s-mgr", level: "manager", reportsToId: "s-lead", status: "active" },
    { id: "s-mgr2", level: "manager", reportsToId: "s-lead", status: "active" },
    { id: "s-op", level: "operator", reportsToId: "s-mgr", status: "active" },
    { id: "s-op2", level: "operator", reportsToId: "s-mgr", status: "active" },
    { id: "s-out", level: "operator", reportsToId: "s-lead", status: "active" },
  ];
  h.teams = new Map([
    ["t-mine", { leadId: null, members: ["s-op", "s-op2"] }],
    ["t-mixed", { leadId: null, members: ["s-op", "s-out"] }],
    ["t-op", { leadId: "s-op", members: [] }],
    ["t-self", { leadId: "s-mgr", members: [] }],
    ["t-other", { leadId: "s-mgr2", members: [] }],
  ]);
  h.audits = [];
});

describe("setTeamLeadAction", () => {
  it("lets an L2 make someone lead of a team made up of their own people", async () => {
    h.ctx = MANAGER;
    expect(await setTeamLeadAction(form({ teamId: "t-mine", staffId: "s-op" }))).toEqual({ ok: true, message: "Lead set." });
    expect(h.audits).toEqual(["team.lead.set"]);
  });

  it("refuses an L2 a lead whose team reaches someone outside their own team", async () => {
    h.ctx = MANAGER;
    expect(await setTeamLeadAction(form({ teamId: "t-mixed", staffId: "s-op" }))).toEqual({
      ok: false,
      error: "Someone on that team is outside your own team, so you cannot choose its lead. Ask a Senior Admin.",
    });
    // And the lead themselves must still be someone they manage.
    expect(await setTeamLeadAction(form({ teamId: "t-mine", staffId: "s-out" }))).toMatchObject({ ok: false, error: expect.stringMatching(/own team/) });
    expect(h.audits).toEqual([]);
  });

  it("checks the outgoing lead too, when clearing or replacing them", async () => {
    h.ctx = MANAGER;
    const outside = { ok: false, error: "That team's lead is outside your own team, so you cannot change its lead. Ask a Senior Admin." };
    // A peer's team: no clearing it, and no swapping in their own person.
    expect(await setTeamLeadAction(form({ teamId: "t-other", staffId: "" }))).toEqual(outside);
    expect(await setTeamLeadAction(form({ teamId: "t-other", staffId: "s-op" }))).toEqual(outside);
    // Stepping down is a change to their own access.
    expect(await setTeamLeadAction(form({ teamId: "t-self", staffId: "" }))).toMatchObject({ ok: false, error: expect.stringMatching(/your own access/) });
    expect(h.audits).toEqual([]);
    // Their own person's team is theirs to change.
    expect(await setTeamLeadAction(form({ teamId: "t-op", staffId: "" }))).toEqual({ ok: true, message: "Lead cleared." });
  });

  it("leaves L1 and L0 as they were", async () => {
    h.ctx = LEAD;
    expect((await setTeamLeadAction(form({ teamId: "t-mixed", staffId: "s-op" }))).ok).toBe(true);
    expect((await setTeamLeadAction(form({ teamId: "t-other", staffId: "" }))).ok).toBe(true);
    h.ctx = OWNER;
    expect((await setTeamLeadAction(form({ teamId: "t-mixed", staffId: "s-owner" }))).ok).toBe(true);
  });
});

describe("addTeamMemberAction", () => {
  it("lets an L2 add their own person to a team with no lead, one they lead, or one led by their own person", async () => {
    h.ctx = MANAGER;
    for (const teamId of ["t-mine", "t-self", "t-op"]) {
      expect(await addTeamMemberAction(form({ teamId, staffId: "s-op2" })), teamId).toEqual({ ok: true, message: "Added to the team." });
    }
  });

  it("refuses an L2 a team whose lead is outside their own team", async () => {
    h.ctx = MANAGER;
    expect(await addTeamMemberAction(form({ teamId: "t-other", staffId: "s-op2" }))).toEqual({
      ok: false,
      error: "That team's lead is outside your own team, so you cannot add people to it. Ask a Senior Admin.",
    });
    expect(h.audits).toEqual([]);
  });

  it("refuses an L2 a team with no lead when someone on it is outside their own team", async () => {
    h.ctx = MANAGER;
    expect(await addTeamMemberAction(form({ teamId: "t-mixed", staffId: "s-op2" }))).toEqual({
      ok: false,
      error: "Someone on that team is outside your own team, so you cannot add people to it. Ask a Senior Admin.",
    });
    expect(h.audits).toEqual([]);
  });

  it("leaves an L1 free to add anyone they manage to any team", async () => {
    h.ctx = LEAD;
    expect((await addTeamMemberAction(form({ teamId: "t-other", staffId: "s-op2" }))).ok).toBe(true);
  });
});

describe("createRoleAction", () => {
  it("hands back the new role's id, so the editor can open it", async () => {
    h.ctx = OWNER;
    expect(await createRoleAction(form({ name: "Night desk", description: "", capability: "leads.view" }))).toEqual({
      ok: true,
      message: "Created the Night desk role.",
      roleId: "role_night",
    });
  });

  it("returns no id with a refusal", async () => {
    h.ctx = LEAD;
    expect(await createRoleAction(form({ name: "Night desk", description: "", capability: "leads.view" }))).toEqual({
      ok: false,
      error: "Only a Super Admin (L0) can create or change roles.",
    });
  });
});

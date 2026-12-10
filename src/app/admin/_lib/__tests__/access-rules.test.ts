// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  type AccessActor,
  type StaffNode,
  FINANCE_REFUSAL,
  SELF_EDIT_REFUSAL,
  grantRefusal,
  levelGainRefusal,
  levelLineRefusal,
  levelRefusal,
  manageRefusal,
  managerRefusal,
  reachRefusal,
  reportingLine,
  roleEditRefusal,
  roleRefusal,
  scopeRefusal,
} from "../access-rules";
import {
  type Capability,
  type DataReach,
  type StaffLevelName,
  CAPABILITIES,
  DEFAULT_ROLES,
  defaultRoleCapabilities,
  resolveAccess,
} from "../capabilities";

/**
 * The hierarchy rules, one at a time. Every refusal is a sentence or null, and
 * the screens call the same functions to decide which controls to offer, so a
 * rule that is wrong here is wrong on the server AND in the UI.
 */

function actor(
  staffId: string,
  level: StaffLevelName,
  capabilities: readonly Capability[] = [],
  reach?: DataReach,
): AccessActor {
  return { staffId, level, capabilities: new Set(capabilities), ...(reach ? { reach: { mode: reach } } : {}) };
}

const OWNER = actor("s-owner", "owner", CAPABILITIES);
const LEAD = actor("s-lead", "lead", [...defaultRoleCapabilities("role_senior_admin"), "access.manage"]);
const MANAGER = actor("s-mgr", "manager", [...defaultRoleCapabilities("role_manager"), "access.manage"], "team");
const OPERATOR = actor("s-op", "operator", defaultRoleCapabilities("role_executive"), "own");

const role = (id: string) => DEFAULT_ROLES.find((r) => r.id === id)!;

/**
 *   s-owner (L0)          s-owner2 (L0)
 *   ├─ s-lead (L1)        └─ s-lead2 (L1)
 *   │  ├─ s-mgr (L2)
 *   │  │  ├─ s-op (L3)
 *   │  │  │  └─ s-view (viewer)   ← indirect report of s-mgr
 *   │  │  └─ s-op2 (L3)
 *   │  └─ s-mgr2 (L2)
 *   │     └─ s-op3 (L3)            ← on a team s-mgr leads, not in s-mgr's line
 *   └─ s-gone (L3, offboarded)
 */
const NODES: StaffNode[] = [
  { staffId: "s-owner", level: "owner", reportsToId: null, status: "active" },
  { staffId: "s-owner2", level: "owner", reportsToId: null, status: "active" },
  { staffId: "s-lead", level: "lead", reportsToId: "s-owner", status: "active" },
  { staffId: "s-lead2", level: "lead", reportsToId: "s-owner2", status: "active" },
  { staffId: "s-mgr", level: "manager", reportsToId: "s-lead", status: "active" },
  { staffId: "s-mgr2", level: "manager", reportsToId: "s-lead", status: "active" },
  { staffId: "s-op", level: "operator", reportsToId: "s-mgr", status: "active" },
  { staffId: "s-op2", level: "operator", reportsToId: "s-mgr", status: "active" },
  { staffId: "s-op3", level: "operator", reportsToId: "s-mgr2", status: "active" },
  { staffId: "s-view", level: "viewer", reportsToId: "s-op", status: "active" },
  { staffId: "s-gone", level: "operator", reportsToId: "s-owner", status: "offboarded" },
];
const node = (staffId: string) => NODES.find((n) => n.staffId === staffId)!;

/** What `managedTeam` hands the rule for s-mgr: their line plus the team they lead (s-op3). */
const MGR_TEAM = new Set([...reportingLine(NODES, "s-mgr"), "s-op3"]);
const NOBODY = new Set<string>();

describe("reportingLine", () => {
  it("is everyone below, direct and indirect, and nobody beside or above", () => {
    expect([...reportingLine(NODES, "s-mgr")].sort()).toEqual(["s-op", "s-op2", "s-view"]);
    expect([...reportingLine(NODES, "s-lead")].sort()).toEqual(["s-mgr", "s-mgr2", "s-op", "s-op2", "s-op3", "s-view"]);
    expect(reportingLine(NODES, "s-view").size).toBe(0);
    expect(reportingLine(NODES, "nobody").size).toBe(0);
  });

  it("stops on a loop already in the data, and never lists the person themselves", () => {
    const loop = [
      { staffId: "a", reportsToId: "b" },
      { staffId: "b", reportsToId: "c" },
      { staffId: "c", reportsToId: "a" },
    ];
    expect([...reportingLine(loop, "a")].sort()).toEqual(["b", "c"]);
    expect([...reportingLine([{ staffId: "me", reportsToId: "me" }], "me")]).toEqual([]);
  });
});

describe("manageRefusal", () => {
  it("refuses everyone their own access, a Super Admin included", () => {
    for (const who of [OWNER, LEAD, MANAGER, OPERATOR]) {
      expect(manageRefusal(who, node(who.staffId), MGR_TEAM), who.level).toBe(SELF_EDIT_REFUSAL);
    }
  });

  it("lets an L0 act on anyone else, another L0 included", () => {
    for (const target of NODES.filter((n) => n.staffId !== "s-owner")) {
      expect(manageRefusal(OWNER, target, NOBODY), target.staffId).toBeNull();
    }
  });

  it("refuses an L1 a peer or a senior, and lets them act on anyone below without a team", () => {
    expect(manageRefusal(LEAD, node("s-lead2"), NOBODY)).toBe("You can only manage people below your own level (L1).");
    expect(manageRefusal(LEAD, node("s-owner"), NOBODY)).toMatch(/below your own level/);
    for (const id of ["s-mgr", "s-mgr2", "s-op", "s-op3", "s-view"]) {
      expect(manageRefusal(LEAD, node(id), NOBODY), id).toBeNull();
    }
  });

  it("lets an L2 act on their direct and indirect reports and the team they lead", () => {
    for (const id of ["s-op", "s-op2", "s-view", "s-op3"]) {
      expect(manageRefusal(MANAGER, node(id), MGR_TEAM), id).toBeNull();
    }
  });

  it("refuses an L2 anyone outside their own team", () => {
    const outsider = { staffId: "s-op9", level: "operator" as const };
    expect(manageRefusal(MANAGER, outsider, MGR_TEAM)).toBe(
      "You can only manage people in your own team — the people who report to you.",
    );
  });

  it("refuses an L2 a peer even when that peer sits in their team", () => {
    const peerOnTeam = new Set([...MGR_TEAM, "s-mgr2"]);
    expect(manageRefusal(MANAGER, node("s-mgr2"), peerOnTeam)).toBe("You can only manage people below your own level (L2).");
    expect(manageRefusal(MANAGER, node("s-lead"), peerOnTeam)).toMatch(/below your own level/);
  });

  it("leaves an L3 nobody to manage", () => {
    expect(manageRefusal(OPERATOR, node("s-op2"), NOBODY)).toMatch(/below your own level \(L3\)/);
    // A legacy viewer ranks below L3, but is still not their team.
    expect(manageRefusal(OPERATOR, node("s-view"), NOBODY)).toMatch(/own team/);
  });
});

describe("levelRefusal", () => {
  it("never offers the legacy viewer level, not even to an L0", () => {
    for (const who of [OWNER, LEAD, MANAGER]) {
      expect(levelRefusal(who, "operator", "viewer", 2)).toBe(
        "Pick L0, L1, L2 or L3. For look-only access, give the Read only role.",
      );
    }
  });

  it("lets an L0 set any level, including making another L0", () => {
    for (const next of ["owner", "lead", "manager", "operator"] as const) {
      expect(levelRefusal(OWNER, "operator", next, 1), next).toBeNull();
    }
  });

  it("refuses to demote the last active L0, and allows it once there is another", () => {
    expect(levelRefusal(OWNER, "owner", "lead", 1)).toBe("This is the last Super Admin. Make someone else L0 first.");
    expect(levelRefusal(OWNER, "owner", "operator", 0)).toMatch(/last Super Admin/);
    expect(levelRefusal(OWNER, "owner", "lead", 2)).toBeNull();
    // Staying L0 is not a demotion.
    expect(levelRefusal(OWNER, "owner", "owner", 1)).toBeNull();
  });

  it("lets everyone else set only levels below their own", () => {
    expect(levelRefusal(LEAD, "operator", "manager", 2)).toBeNull();
    expect(levelRefusal(LEAD, "operator", "operator", 2)).toBeNull();
    expect(levelRefusal(LEAD, "manager", "lead", 2)).toBe("You can only set a level below your own (L1).");
    expect(levelRefusal(LEAD, "manager", "owner", 2)).toMatch(/below your own \(L1\)/);

    expect(levelRefusal(MANAGER, "operator", "operator", 2)).toBeNull();
    expect(levelRefusal(MANAGER, "operator", "manager", 2)).toBe("You can only set a level below your own (L2).");

    expect(levelRefusal(OPERATOR, "operator", "operator", 2)).toMatch(/below your own \(L3\)/);
  });
});

describe("levelLineRefusal", () => {
  it("refuses a level their manager is not above, or one not above their reports", () => {
    expect(levelLineRefusal(NODES, "s-op", "manager")).toBe("Their manager is not above L2. Give them a more senior manager first.");
    expect(levelLineRefusal(NODES, "s-mgr", "operator")).toBe(
      "2 people who report to them are not below L3. Move them to another manager first.",
    );
    expect(levelLineRefusal(NODES, "s-mgr2", "operator")).toMatch(/^1 person who reports to them is not below L3/);
  });

  it("allows a level that keeps the line the right way up, and ignores people who have left", () => {
    expect(levelLineRefusal(NODES, "s-op3", "operator")).toBeNull();
    expect(levelLineRefusal(NODES, "s-lead2", "manager")).toBeNull();
    // An L0 may sit under another L0.
    expect(levelLineRefusal(NODES, "s-lead2", "owner")).toBeNull();
    const gone = NODES.map((n) => (n.staffId === "s-op3" ? { ...n, status: "offboarded" } : n));
    expect(levelLineRefusal(gone, "s-mgr2", "operator")).toBeNull();
    expect(levelLineRefusal([...NODES, { staffId: "s-new", level: "operator", reportsToId: "s-gone" }], "s-new", "lead")).toBeNull();
  });
});

describe("levelGainRefusal", () => {
  const access = (level: StaffLevelName, role?: string) =>
    resolveAccess(level, [], new Date(), role ? role_(role) : undefined).capabilities;
  const role_ = (id: string) => DEFAULT_ROLES.find((r) => r.id === id)!;

  it("refuses an L1 a promotion that switches on finance the old ceiling clipped", () => {
    expect(levelGainRefusal(LEAD, access("operator", "role_finance"), access("manager", "role_finance"))).toBe(FINANCE_REFUSAL);
  });

  it("refuses a promotion into a standard role beyond the actor, naming what is gained", () => {
    const narrow = actor("s-lead", "lead", ["people.view", "leads.view", "leads.manage", "access.manage"]);
    expect(levelGainRefusal(narrow, access("operator"), access("manager"))).toBe(
      "You can only give access you hold yourself. At that level they would also get: Edit tutors, Edit students, Manage media, See analytics.",
    );
    expect(levelGainRefusal(LEAD, access("operator"), access("manager"))).toBeNull();
  });

  it("never refuses an L0, or a change that gains nothing", () => {
    expect(levelGainRefusal(OWNER, access("operator", "role_finance"), access("manager", "role_finance"))).toBeNull();
    expect(levelGainRefusal(LEAD, access("manager", "role_finance"), access("operator", "role_finance"))).toBeNull();
  });
});

describe("scopeRefusal", () => {
  const mumbai = [{ kind: "city", refId: "mumbai" }];

  it("lets an L0 or an unscoped actor add any place", () => {
    expect(scopeRefusal({ level: "owner", scopes: mumbai }, { kind: "country", refId: "IN" })).toBeNull();
    expect(scopeRefusal(LEAD, { kind: "country", refId: "IN" })).toBeNull();
  });

  it("keeps a territory-bound actor inside their own territory", () => {
    const scoped = { ...MANAGER, scopes: mumbai };
    expect(scopeRefusal(scoped, { kind: "city", refId: "mumbai" })).toBeNull();
    expect(scopeRefusal(scoped, { kind: "city", refId: "delhi" })).toBe("You can only give access to places inside your own territory.");
    expect(scopeRefusal(scoped, { kind: "country", refId: "IN" })).toMatch(/inside your own territory/);
    // A territory that has ended gives nothing to pass on.
    const ended = { ...MANAGER, scopes: [{ ...mumbai[0]!, endedAt: new Date("2026-01-01") }] };
    expect(scopeRefusal(ended, { kind: "city", refId: "mumbai" })).toMatch(/inside your own territory/);
  });
});

describe("roleRefusal", () => {
  it("refuses an archived role to everyone, an L0 included", () => {
    const archived = { ...role("role_executive"), archivedAt: new Date("2026-12-01") };
    expect(roleRefusal(OWNER, archived)).toBe("That role is archived. Pick a live one.");
    expect(roleRefusal(LEAD, archived)).toBe("That role is archived. Pick a live one.");
  });

  it("lets an L0 give any live role, finance included", () => {
    for (const r of DEFAULT_ROLES) expect(roleRefusal(OWNER, r), r.id).toBeNull();
  });

  it("never lets anyone below L0 give a finance role, even one who holds finance themselves", () => {
    const leadWithMoney = actor("s-lead", "lead", [...LEAD.capabilities, ...defaultRoleCapabilities("role_finance")]);
    expect(roleRefusal(LEAD, role("role_finance"))).toBe(FINANCE_REFUSAL);
    expect(roleRefusal(leadWithMoney, role("role_finance"))).toBe(FINANCE_REFUSAL);
    expect(roleRefusal(MANAGER, { capabilities: ["leads.view", "money.rates"] })).toBe(FINANCE_REFUSAL);
  });

  it("only lets them give a role whose every capability they hold, naming what is beyond them", () => {
    expect(roleRefusal(LEAD, role("role_support"))).toBeNull();
    expect(roleRefusal(MANAGER, role("role_executive"))).toBeNull();
    expect(roleRefusal(MANAGER, role("role_tutor_success"))).toBe(
      "You can only give access you hold yourself. This role also includes: Verify tutor documents, Moderate reviews, Watch a classroom.",
    );
    expect(roleRefusal(LEAD, { capabilities: ["leads.view", "pii.reveal"] })).toMatch(/Reveal contact details\.$/);
  });
});

describe("grantRefusal", () => {
  it("refuses a capability that does not exist, whoever asks and whichever way", () => {
    for (const who of [OWNER, LEAD]) {
      expect(grantRefusal(who, "money.everything", "allow")).toBe("That is not a known permission.");
      expect(grantRefusal(who, "money.everything", "deny")).toBe("That is not a known permission.");
    }
  });

  it("always allows a block: it only takes access away", () => {
    for (const who of [LEAD, MANAGER, OPERATOR]) {
      expect(grantRefusal(who, "money.view", "deny")).toBeNull();
      expect(grantRefusal(who, "settings.manage", "deny")).toBeNull();
    }
  });

  it("lets an L0 give anything, finance included", () => {
    expect(grantRefusal(OWNER, "payouts.manage", "allow")).toBeNull();
    expect(grantRefusal(OWNER, "money.rates", "allow")).toBeNull();
  });

  it("refuses finance to anyone below L0, whatever they hold", () => {
    const leadWithMoney = actor("s-lead", "lead", ["money.view", "money.rates", "access.manage"]);
    expect(grantRefusal(leadWithMoney, "money.view", "allow")).toBe(FINANCE_REFUSAL);
    expect(grantRefusal(LEAD, "leads.refund", "allow")).toBe(FINANCE_REFUSAL);
  });

  it("lets them give only what they hold", () => {
    expect(grantRefusal(LEAD, "reviews.moderate", "allow")).toBeNull();
    expect(grantRefusal(LEAD, "pii.reveal", "allow")).toBe("You can only give access you hold yourself.");
    expect(grantRefusal(MANAGER, "tutors.verify", "allow")).toBe("You can only give access you hold yourself.");
  });
});

describe("reachRefusal", () => {
  it("lets an L0 give any reach", () => {
    for (const next of ["all", "team", "own"] as const) expect(reachRefusal(OWNER, next)).toBeNull();
  });

  it("reads an actor with no stored reach as all", () => {
    expect(reachRefusal(LEAD, "all")).toBeNull();
  });

  it("never lets someone give reach wider than their own", () => {
    expect(reachRefusal(MANAGER, "own")).toBeNull();
    expect(reachRefusal(MANAGER, "team")).toBeNull();
    expect(reachRefusal(MANAGER, "all")).toBe("You can only give record access as wide as your own (their team's records).");
    expect(reachRefusal(OPERATOR, "own")).toBeNull();
    expect(reachRefusal(OPERATOR, "team")).toMatch(/as wide as your own \(only records assigned to them\)/);
    expect(reachRefusal(OPERATOR, "all")).toMatch(/as wide as your own/);
  });
});

describe("roleEditRefusal", () => {
  it("leaves roles to an L0", () => {
    expect(roleEditRefusal(OWNER)).toBeNull();
    for (const who of [LEAD, MANAGER, OPERATOR]) {
      expect(roleEditRefusal(who)).toBe("Only a Super Admin (L0) can create or change roles.");
    }
  });
});

describe("managerRefusal", () => {
  it("refuses a person as their own manager", () => {
    expect(managerRefusal(NODES, "s-op", "s-op")).toBe("Nobody can be their own manager.");
  });

  it("refuses a person or a manager who is not there, or has left", () => {
    expect(managerRefusal(NODES, "s-nobody", "s-mgr")).toBe("That person no longer exists.");
    expect(managerRefusal(NODES, "s-op", "s-nobody")).toMatch(/no longer works here/);
    expect(managerRefusal(NODES, "s-op", "s-gone")).toMatch(/no longer works here/);
  });

  it("refuses a loop, through a direct or an indirect report", () => {
    const loop = "That would make a loop: the manager you picked already reports to this person.";
    expect(managerRefusal(NODES, "s-mgr", "s-op")).toBe(loop);
    // s-view is below s-mgr through s-op, and below s-lead through both.
    expect(managerRefusal(NODES, "s-mgr", "s-view")).toBe(loop);
    expect(managerRefusal(NODES, "s-lead", "s-view")).toBe(loop);
  });

  it("wants a manager more senior than the person", () => {
    expect(managerRefusal(NODES, "s-op2", "s-op")).toBe(
      "A manager must be more senior than the person reporting to them. Pick someone above L3.",
    );
    expect(managerRefusal(NODES, "s-mgr", "s-mgr2")).toMatch(/above L2/);
    expect(managerRefusal(NODES, "s-lead2", "s-mgr")).toMatch(/above L1/);
  });

  it("allows a more senior manager, and an L0 reporting to another L0", () => {
    expect(managerRefusal(NODES, "s-op", "s-mgr2")).toBeNull();
    expect(managerRefusal(NODES, "s-op3", "s-owner2")).toBeNull();
    expect(managerRefusal(NODES, "s-owner2", "s-owner")).toBeNull();
  });
});

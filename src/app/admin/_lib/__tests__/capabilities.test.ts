import { describe, expect, it } from "vitest";

import {
  ASSIGNABLE_LEVELS,
  CAPABILITIES,
  CAPABILITY_LABELS,
  CAPABILITY_MODULES,
  DEFAULT_ROLES,
  DEFAULT_ROLE_FOR_LEVEL,
  FINANCE_CAPABILITIES,
  LEVEL_RANK,
  STAFF_LEVELS,
  containsFinance,
  defaultReachForLevel,
  defaultRoleCapabilities,
  effectiveCapabilities,
  isCapability,
  isDataReach,
  isFinanceCapability,
  isGrantActive,
  levelCapabilities,
  levelCeiling,
  levelLabel,
  outranks,
  requiresReason,
  resolveAccess,
  standardRoleFor,
} from "../capabilities";

describe("the capability catalogue", () => {
  it("has no duplicates", () => {
    expect(new Set(CAPABILITIES).size).toBe(CAPABILITIES.length);
  });

  it("labels every capability, so the access review is readable", () => {
    for (const capability of CAPABILITIES) {
      expect(CAPABILITY_LABELS[capability], `${capability} has no label`).toBeTruthy();
    }
    expect(Object.keys(CAPABILITY_LABELS).sort()).toEqual([...CAPABILITIES].sort());
  });

  it("recognises only known capabilities", () => {
    expect(isCapability("money.approve")).toBe(true);
    expect(isCapability("money.approve ")).toBe(false);
    expect(isCapability("MONEY.APPROVE")).toBe(false);
    expect(isCapability("__proto__")).toBe(false);
    expect(isCapability("")).toBe(false);
  });
});

describe("levels", () => {
  it("gives owner everything", () => {
    expect(levelCapabilities("owner").size).toBe(CAPABILITIES.length);
  });

  it("never gives a junior level more than a senior one", () => {
    const ordered = [...STAFF_LEVELS].sort((a, b) => LEVEL_RANK[a] - LEVEL_RANK[b]);
    for (let i = 1; i < ordered.length; i += 1) {
      const senior = levelCapabilities(ordered[i - 1]!);
      const junior = levelCapabilities(ordered[i]!);
      for (const capability of junior) {
        expect(senior.has(capability), `${ordered[i]} has ${capability} but ${ordered[i - 1]} does not`).toBe(true);
      }
    }
  });

  it("withholds the dangerous capabilities below owner", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      const caps = levelCapabilities(level);
      expect(caps.has("access.manage"), `${level} must not manage access`).toBe(false);
      expect(caps.has("money.approve"), `${level} must not approve money`).toBe(false);
      expect(caps.has("impersonate"), `${level} must not impersonate`).toBe(false);
      expect(caps.has("integrations.manage"), `${level} must not manage integrations`).toBe(false);
      expect(caps.has("pii.reveal"), `${level} must not reveal PII by level alone`).toBe(false);
      // The old L1 baseline handed every lead money.view; finance is now by name only.
      expect(containsFinance([...caps]), `${level} must not see money by level alone`).toBe(false);
    }
  });

  it("gives viewer read-only capabilities only", () => {
    for (const capability of levelCapabilities("viewer")) {
      expect(capability.endsWith(".view"), `${capability} is not read-only`).toBe(true);
    }
  });
});

describe("grants", () => {
  it("adds a capability the level does not confer", () => {
    expect(effectiveCapabilities("operator", [{ capability: "pii.reveal" }]).has("pii.reveal")).toBe(true);
  });

  it("ignores an expired grant", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const caps = effectiveCapabilities("operator", [{ capability: "pii.reveal", expiresAt: "2026-11-08T23:59:59Z" }], now);
    expect(caps.has("pii.reveal")).toBe(false);
  });

  it("honours a grant that has not expired yet", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const caps = effectiveCapabilities("operator", [{ capability: "pii.reveal", expiresAt: "2026-11-10T00:00:00Z" }], now);
    expect(caps.has("pii.reveal")).toBe(true);
  });

  it("treats an unparseable expiry as expired rather than permanent", () => {
    expect(isGrantActive({ capability: "x", expiresAt: "not-a-date" })).toBe(false);
  });

  it("ignores an unknown capability string, so a stale row cannot widen access", () => {
    const caps = effectiveCapabilities("viewer", [
      { capability: "money.approve_all" },
      { capability: "__proto__" },
      { capability: "" },
    ]);
    expect(caps.has("money.approve")).toBe(false);
    expect(caps.size).toBe(levelCapabilities("viewer").size);
  });
});

describe("outranks", () => {
  it("lets owner act on everyone", () => {
    for (const level of STAFF_LEVELS) expect(outranks("owner", level)).toBe(true);
  });

  it("refuses a peer at the same level", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      expect(outranks(level, level)).toBe(false);
    }
  });

  it("refuses acting upward", () => {
    expect(outranks("manager", "lead")).toBe(false);
    expect(outranks("viewer", "owner")).toBe(false);
  });

  it("allows acting downward", () => {
    expect(outranks("lead", "manager")).toBe(true);
    expect(outranks("manager", "operator")).toBe(true);
  });
});

describe("reason-gated capabilities", () => {
  it("covers every money, access and privacy action", () => {
    for (const capability of [
      "access.manage", "pii.reveal", "money.approve", "payments.record",
      "payouts.manage", "leads.refund", "impersonate", "data.export",
    ] as const) {
      expect(requiresReason(capability), `${capability} should need a reason`).toBe(true);
    }
  });

  it("does not demand a reason for ordinary work", () => {
    expect(requiresReason("leads.manage")).toBe(false);
    expect(requiresReason("content.edit")).toBe(false);
  });
});

describe("resolveAccess", () => {
  const NOW = new Date("2026-12-09T00:00:00Z");
  const LATER = "2026-12-31T00:00:00Z";
  const EARLIER = "2026-12-01T00:00:00Z";
  const role = (...capabilities: string[]) => ({ capabilities });

  it("gives an L0 everything, from being owner, whatever their role or blocks say", () => {
    const access = resolveAccess("owner", [{ capability: "money.view", effect: "deny" }], NOW, role());
    expect(access.capabilities.size).toBe(CAPABILITIES.length);
    expect(new Set(access.source.values())).toEqual(new Set(["owner"]));
    expect(access.denied.size).toBe(0);
    expect(access.clipped.size).toBe(0);
  });

  it("is the role plus named grants, and says where each came from", () => {
    const access = resolveAccess(
      "operator",
      [{ capability: "pii.reveal" }, { capability: "leads.view", effect: "allow" }],
      NOW,
      role("leads.view", "convos.view"),
    );
    expect([...access.capabilities].sort()).toEqual(["convos.view", "leads.view", "pii.reveal"]);
    expect(access.source.get("leads.view")).toBe("role");
    expect(access.source.get("pii.reveal")).toBe("grant");
  });

  it("lets a block win over the role and over a grant", () => {
    const access = resolveAccess(
      "lead",
      [{ capability: "leads.manage", effect: "deny" }, { capability: "pii.reveal", effect: "deny" }],
      NOW,
      role("leads.view", "leads.manage"),
    );
    expect(access.capabilities.has("leads.manage")).toBe(false);
    expect(access.capabilities.has("leads.view")).toBe(true);
    expect([...access.denied].sort()).toEqual(["leads.manage", "pii.reveal"]);
    const both = resolveAccess("lead", [{ capability: "pii.reveal" }, { capability: "pii.reveal", effect: "deny" }], NOW, null);
    expect(both.capabilities.has("pii.reveal")).toBe(false);
  });

  it("ignores expired grants and expired blocks alike", () => {
    const access = resolveAccess(
      "operator",
      [
        { capability: "pii.reveal", expiresAt: EARLIER },
        { capability: "leads.manage", effect: "deny", expiresAt: EARLIER },
        { capability: "classroom.watch", expiresAt: LATER },
      ],
      NOW,
      role("leads.manage"),
    );
    expect(access.capabilities.has("pii.reveal")).toBe(false);
    expect(access.capabilities.has("leads.manage")).toBe(true);
    expect(access.capabilities.has("classroom.watch")).toBe(true);
    expect(access.denied.size).toBe(0);
  });

  it("clips what the level may not hold, and reports it rather than refusing it", () => {
    const access = resolveAccess(
      "manager",
      [{ capability: "integrations.manage" }],
      NOW,
      role("settings.manage", "leads.view"),
    );
    expect([...access.capabilities]).toEqual(["leads.view"]);
    expect([...access.clipped].sort()).toEqual(["integrations.manage", "settings.manage"]);
    const executive = resolveAccess("operator", [], NOW, role(...defaultRoleCapabilities("role_finance")));
    expect(executive.capabilities.has("money.view")).toBe(true);
    expect([...executive.clipped].sort()).toEqual(["money.approve", "payouts.manage"]);
  });

  it("lets money.view bring money.rates with it, unless rates are blocked", () => {
    const viaGrant = resolveAccess("operator", [{ capability: "money.view" }], NOW, role());
    expect(viaGrant.capabilities.has("money.rates")).toBe(true);
    expect(viaGrant.source.get("money.rates")).toBe("grant");
    const viaRole = resolveAccess("operator", [], NOW, role("money.view"));
    expect(viaRole.source.get("money.rates")).toBe("role");
    const blocked = resolveAccess("operator", [{ capability: "money.rates", effect: "deny" }], NOW, role("money.view"));
    expect(blocked.capabilities.has("money.rates")).toBe(false);
    // The other way round implies nothing.
    expect(resolveAccess("operator", [], NOW, role("money.rates")).capabilities.has("money.view")).toBe(false);
  });

  it("falls back to the level's default role when roles are not loaded, without any finance", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      const access = resolveAccess(level, [], NOW, undefined);
      expect([...access.capabilities].sort(), level).toEqual(
        [...defaultRoleCapabilities(DEFAULT_ROLE_FOR_LEVEL[level])].sort(),
      );
      expect(containsFinance([...access.capabilities]), level).toBe(false);
    }
  });

  it("gives someone with no role their level's standard role, never nothing", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      const standard = [...defaultRoleCapabilities(DEFAULT_ROLE_FOR_LEVEL[level])].sort();
      expect([...resolveAccess(level, [], NOW, null).capabilities].sort(), level).toEqual(standard);
      expect(standardRoleFor(level)?.id, level).toBe(DEFAULT_ROLE_FOR_LEVEL[level]);
    }
    // Grants and blocks still apply on top of it.
    const access = resolveAccess("operator", [{ capability: "classroom.watch" }, { capability: "convos.send", effect: "deny" }], NOW, null);
    expect(access.capabilities.has("classroom.watch")).toBe(true);
    expect(access.capabilities.has("convos.send")).toBe(false);
    expect(access.capabilities.has("leads.manage")).toBe(true);
  });

  it("names the standard role, and L0 has none", () => {
    expect(standardRoleFor("operator")?.name).toBe("Executive");
    expect(standardRoleFor("lead")?.name).toBe("Senior Admin");
    expect(standardRoleFor("owner")).toBeNull();
  });

  it("ignores unknown strings in a role and in grants", () => {
    const access = resolveAccess(
      "lead",
      [{ capability: "money.everything" }, { capability: "leads.view ", effect: "deny" }],
      NOW,
      role("leads.view", "__proto__", "LEADS.MANAGE"),
    );
    expect([...access.capabilities]).toEqual(["leads.view"]);
    expect(access.denied.size).toBe(0);
  });
});

describe("modules and finance", () => {
  it("puts every capability in exactly one module, and nothing else", () => {
    const listed = CAPABILITY_MODULES.flatMap((module) => module.capabilities);
    expect([...listed].sort()).toEqual([...CAPABILITIES].sort());
    expect(new Set(CAPABILITY_MODULES.map((module) => module.id)).size).toBe(CAPABILITY_MODULES.length);
  });

  it("makes the finance set exactly the finance module", () => {
    const finance = CAPABILITY_MODULES.find((module) => module.id === "finance")!;
    expect([...FINANCE_CAPABILITIES].sort()).toEqual([...finance.capabilities].sort());
    for (const capability of CAPABILITIES) {
      expect(isFinanceCapability(capability), capability).toBe(finance.capabilities.includes(capability));
    }
    expect(isFinanceCapability("money.everything")).toBe(false);
  });
});

describe("the default roles", () => {
  it("have unique ids and names, and only known capabilities", () => {
    expect(new Set(DEFAULT_ROLES.map((role) => role.id)).size).toBe(DEFAULT_ROLES.length);
    expect(new Set(DEFAULT_ROLES.map((role) => role.name.toLowerCase())).size).toBe(DEFAULT_ROLES.length);
    for (const role of DEFAULT_ROLES) {
      for (const capability of role.capabilities) expect(isCapability(capability), `${role.id}: ${capability}`).toBe(true);
      expect(new Set(role.capabilities).size, `${role.id} lists a capability twice`).toBe(role.capabilities.length);
    }
  });

  it("keep finance in the Finance & Accounts role only", () => {
    for (const role of DEFAULT_ROLES) {
      expect(containsFinance(role.capabilities), role.id).toBe(role.id === "role_finance");
    }
  });

  it("give each level a role that exists and fits under its ceiling", () => {
    for (const [level, roleId] of Object.entries(DEFAULT_ROLE_FOR_LEVEL)) {
      const role = DEFAULT_ROLES.find((candidate) => candidate.id === roleId);
      expect(role, `${level} -> ${roleId}`).toBeDefined();
      const ceiling = levelCeiling(level as keyof typeof DEFAULT_ROLE_FOR_LEVEL);
      expect(role!.capabilities.filter((capability) => !ceiling.has(capability)), level).toEqual([]);
    }
    expect(Object.keys(DEFAULT_ROLE_FOR_LEVEL)).not.toContain("owner");
  });
});

describe("levels as people say them", () => {
  it("labels a level with its code and title", () => {
    expect(levelLabel("owner")).toBe("L0 · Super Admin");
    expect(levelLabel("lead")).toBe("L1 · Senior Admin");
    expect(levelLabel("manager")).toBe("L2 · Manager");
    expect(levelLabel("operator")).toBe("L3 · Executive");
    expect(levelLabel("viewer")).toBe("L3 · Executive (view only)");
  });

  it("never offers the legacy viewer level", () => {
    expect([...ASSIGNABLE_LEVELS]).toEqual(["owner", "lead", "manager", "operator"]);
  });

  it("starts a new person on their level's reach", () => {
    expect(defaultReachForLevel("owner")).toBe("all");
    expect(defaultReachForLevel("lead")).toBe("all");
    expect(defaultReachForLevel("manager")).toBe("team");
    expect(defaultReachForLevel("operator")).toBe("own");
    expect(isDataReach("team")).toBe(true);
    expect(isDataReach("everyone")).toBe(false);
    expect(isDataReach(undefined)).toBe(false);
  });
});

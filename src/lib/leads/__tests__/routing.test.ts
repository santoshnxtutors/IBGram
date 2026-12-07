import { describe, expect, it } from "vitest";

import {
  isAvailable,
  orderRules,
  pickOwner,
  ruleMatches,
  selectRule,
  type RoutingCandidate,
  type RoutingRuleInput,
} from "../routing";

/**
 * The router, strategy by strategy.
 *
 * Three properties matter more than the strategies themselves, because getting
 * them wrong creates work nobody can see:
 *
 *   1. **An offboarded, paused or off-duty person never receives a lead.** An
 *      assigned lead is not "unassigned", so it never appears in the unowned
 *      queue — and its owner has stopped opening the console. The lead is lost
 *      while looking perfectly healthy.
 *   2. **A rule that matches nobody returns null rather than throwing.** The
 *      public site has already accepted the enquiry by the time this runs.
 *      Losing it to an exception is strictly worse than parking it unowned.
 *   3. **Every decision is deterministic.** Two equal candidates must resolve
 *      the same way every run, or the same lead routes differently on a retry.
 */

const NOW = new Date("2026-11-10T10:00:00+05:30");

function staff(overrides: Partial<RoutingCandidate> & { id: string }): RoutingCandidate {
  return {
    status: "active",
    onDutyUntil: null,
    queuePaused: false,
    teamIds: [],
    skills: [],
    ...overrides,
  };
}

function rule(overrides: Partial<RoutingRuleInput> & { id: string }): RoutingRuleInput {
  return {
    name: overrides.name ?? `rule ${overrides.id}`,
    priority: 100,
    enabled: true,
    match: {},
    strategy: "round-robin",
    ...overrides,
  };
}

describe("rule matching", () => {
  it("treats an absent facet as matching anything", () => {
    expect(ruleMatches({}, { subject: "Physics", city: "Gurgaon" })).toBe(true);
    expect(ruleMatches({ subject: "Physics" }, { subject: "Physics", city: "Dubai" })).toBe(true);
  });

  it("ignores case and surrounding whitespace", () => {
    // A rule typed as "Physics" must match a public form that submitted
    // "physics ". A rule that silently never fires is indistinguishable from
    // no rule at all.
    expect(ruleMatches({ subject: "Physics" }, { subject: "physics " })).toBe(true);
    expect(ruleMatches({ city: "gurgaon" }, { city: " Gurgaon" })).toBe(true);
  });

  it("requires every declared facet to match", () => {
    const match = { subject: "Physics", curriculum: "IB" };
    expect(ruleMatches(match, { subject: "Physics", curriculum: "IB" })).toBe(true);
    expect(ruleMatches(match, { subject: "Physics", curriculum: "IGCSE" })).toBe(false);
  });

  it("treats a missing lead facet as not matching a declared one", () => {
    expect(ruleMatches({ city: "Dubai" }, { subject: "Physics" })).toBe(false);
  });

  describe("value bands", () => {
    it("uses an exclusive upper bound so adjacent bands cannot both claim a lead", () => {
      const low = { valueMin: 0, valueMax: 5000 };
      const high = { valueMin: 5000 };
      expect(ruleMatches(low, { value: 5000 })).toBe(false);
      expect(ruleMatches(high, { value: 5000 })).toBe(true);
      expect(ruleMatches(low, { value: 4999 })).toBe(true);
    });

    it("does not match an unvalued lead", () => {
      // Null is "not yet estimated", not zero. Treating it as zero would route
      // every unknown enquiry into the cheapest band.
      expect(ruleMatches({ valueMin: 0 }, { value: null })).toBe(false);
      expect(ruleMatches({ valueMax: 10_000 }, {})).toBe(false);
    });

    it("still matches an unvalued lead when no band is declared", () => {
      expect(ruleMatches({ subject: "Physics" }, { subject: "Physics", value: null })).toBe(true);
    });
  });
});

describe("rule ordering", () => {
  it("drops disabled rules and sorts by priority", () => {
    const ordered = orderRules([
      rule({ id: "c", priority: 10 }),
      rule({ id: "a", priority: 300, enabled: false }),
      rule({ id: "b", priority: 50 }),
    ]);
    expect(ordered.map((r) => r.id)).toEqual(["c", "b"]);
  });

  it("breaks a priority tie on id, so evaluation order is stable", () => {
    // Without this the order is whatever the database returned, and the same
    // lead can route two different ways on two identical runs.
    const ordered = orderRules([rule({ id: "z", priority: 10 }), rule({ id: "a", priority: 10 })]);
    expect(ordered.map((r) => r.id)).toEqual(["a", "z"]);
  });

  it("picks the first matching rule, not the best matching one", () => {
    const chosen = selectRule(
      [
        rule({ id: "specific", priority: 10, match: { subject: "Physics" } }),
        rule({ id: "catchall", priority: 999, match: {} }),
      ],
      { subject: "Physics" },
    );
    expect(chosen?.id).toBe("specific");
  });

  it("falls through to the catch-all when nothing specific matches", () => {
    const chosen = selectRule(
      [
        rule({ id: "specific", priority: 10, match: { subject: "Physics" } }),
        rule({ id: "catchall", priority: 999, match: {} }),
      ],
      { subject: "Chemistry" },
    );
    expect(chosen?.id).toBe("catchall");
  });
});

describe("availability", () => {
  it("excludes anyone who is not active", () => {
    expect(isAvailable(staff({ id: "a", status: "offboarded" }), NOW)).toBe(false);
    expect(isAvailable(staff({ id: "b", status: "paused" }), NOW)).toBe(false);
    expect(isAvailable(staff({ id: "c", status: "active" }), NOW)).toBe(true);
  });

  it("excludes a paused queue", () => {
    expect(isAvailable(staff({ id: "a", queuePaused: true }), NOW)).toBe(false);
  });

  it("excludes an expired duty window but not an absent one", () => {
    const expired = staff({ id: "a", onDutyUntil: new Date(NOW.getTime() - 60_000) });
    const current = staff({ id: "b", onDutyUntil: new Date(NOW.getTime() + 60_000) });
    const undeclared = staff({ id: "c", onDutyUntil: null });

    expect(isAvailable(expired, NOW)).toBe(false);
    expect(isAvailable(current, NOW)).toBe(true);
    // Never declaring a duty window must not mean "off duty", or a team that
    // does not use the feature receives nothing at all.
    expect(isAvailable(undeclared, NOW)).toBe(true);
  });
});

describe("round-robin", () => {
  const candidates = [staff({ id: "a" }), staff({ id: "b" }), staff({ id: "c" })];
  const rules = [rule({ id: "r1", strategy: "round-robin" })];

  it("starts at the first candidate on the first run", () => {
    const decision = pickOwner({ rules, candidates, lead: {}, load: {}, now: NOW });
    expect(decision.ownerId).toBe("a");
    expect(decision.ruleId).toBe("r1");
  });

  it("advances from whoever the rule last assigned", () => {
    expect(
      pickOwner({ rules, candidates, lead: {}, load: {}, lastAssigned: { r1: "a" }, now: NOW })
        .ownerId,
    ).toBe("b");
    expect(
      pickOwner({ rules, candidates, lead: {}, load: {}, lastAssigned: { r1: "b" }, now: NOW })
        .ownerId,
    ).toBe("c");
  });

  it("wraps around the end", () => {
    expect(
      pickOwner({ rules, candidates, lead: {}, load: {}, lastAssigned: { r1: "c" }, now: NOW })
        .ownerId,
    ).toBe("a");
  });

  it("keeps a separate position per rule", () => {
    // Two rules over the same team must not reset each other's cursor.
    const twoRules = [
      rule({ id: "r1", priority: 10, match: { subject: "Physics" } }),
      rule({ id: "r2", priority: 20, match: { subject: "Chemistry" } }),
    ];
    const last = { r1: "a", r2: "c" };
    expect(
      pickOwner({ rules: twoRules, candidates, lead: { subject: "Physics" }, load: {}, lastAssigned: last, now: NOW }).ownerId,
    ).toBe("b");
    expect(
      pickOwner({ rules: twoRules, candidates, lead: { subject: "Chemistry" }, load: {}, lastAssigned: last, now: NOW }).ownerId,
    ).toBe("a");
  });

  it("restarts cleanly when the last owner is no longer available", () => {
    // `findIndex` returns -1, which must land on the first candidate rather
    // than throwing on index -1 + 1 arithmetic.
    const decision = pickOwner({
      rules,
      candidates,
      lead: {},
      load: {},
      lastAssigned: { r1: "someone-who-left" },
      now: NOW,
    });
    expect(decision.ownerId).toBe("a");
  });

  it("skips an unavailable person entirely", () => {
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "a", queuePaused: true }), staff({ id: "b" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBe("b");
  });
});

describe("least-loaded", () => {
  const rules = [rule({ id: "r1", strategy: "least-loaded" })];

  it("picks the lowest open count", () => {
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "a" }), staff({ id: "b" }), staff({ id: "c" })],
      lead: {},
      load: { a: 9, b: 2, c: 5 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("b");
  });

  it("treats an absent load entry as zero", () => {
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "a" }), staff({ id: "fresh" })],
      lead: {},
      load: { a: 3 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("fresh");
  });

  it("breaks a tie deterministically", () => {
    const run = () =>
      pickOwner({
        rules,
        candidates: [staff({ id: "z" }), staff({ id: "a" })],
        lead: {},
        load: { z: 4, a: 4 },
        now: NOW,
      }).ownerId;
    expect(run()).toBe("a");
    expect(run()).toBe("a");
  });

  it("ignores the load of someone unavailable", () => {
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "idle", status: "offboarded" }), staff({ id: "busy" })],
      lead: {},
      load: { idle: 0, busy: 12 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("busy");
  });
});

describe("skill-match", () => {
  const rules = [rule({ id: "r1", strategy: "skill-match" })];

  it("prefers the candidate matching the most lead facets", () => {
    const decision = pickOwner({
      rules,
      candidates: [
        staff({ id: "generalist", skills: ["physics"] }),
        staff({ id: "specialist", skills: ["physics", "ib", "gurgaon"] }),
      ],
      lead: { subject: "Physics", curriculum: "IB", city: "Gurgaon" },
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBe("specialist");
  });

  it("matches case-insensitively", () => {
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "a", skills: [] }), staff({ id: "b", skills: ["PHYSICS"] })],
      lead: { subject: "physics" },
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBe("b");
  });

  it("breaks a skill tie on load", () => {
    const decision = pickOwner({
      rules,
      candidates: [
        staff({ id: "swamped", skills: ["physics"] }),
        staff({ id: "free", skills: ["physics"] }),
      ],
      lead: { subject: "Physics" },
      load: { swamped: 20, free: 1 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("free");
  });

  it("falls back to least-loaded when nobody has the skill", () => {
    // An owned lead beats a perfectly matched unowned one.
    const decision = pickOwner({
      rules,
      candidates: [staff({ id: "a", skills: ["art"] }), staff({ id: "b", skills: ["music"] })],
      lead: { subject: "Physics" },
      load: { a: 7, b: 1 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("b");
    expect(decision.reason).toMatch(/fell back to least loaded/);
  });
});

describe("named", () => {
  it("routes to the named person", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1", strategy: "named", targetStaffId: "lead-1" })],
      candidates: [staff({ id: "lead-1" }), staff({ id: "other" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBe("lead-1");
  });

  it("refuses to route to a named person who has been offboarded", () => {
    // THE bug this module exists to prevent: a rule naming someone who has
    // left creates work that is assigned, therefore invisible, forever.
    const decision = pickOwner({
      rules: [rule({ id: "r1", strategy: "named", targetStaffId: "gone" })],
      candidates: [staff({ id: "gone", status: "offboarded" }), staff({ id: "here" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBeNull();
    expect(decision.reason).toMatch(/unavailable/);
  });

  it("refuses when the named person is not in the candidate set at all", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1", strategy: "named", targetStaffId: "ghost" })],
      candidates: [staff({ id: "here" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBeNull();
    expect(decision.reason).toMatch(/not found/);
  });

  it("reaches a named person outside the rule's team", () => {
    // Naming somebody is explicit; the team filter is for the pooled
    // strategies, so it must not silently veto an explicit choice.
    const decision = pickOwner({
      rules: [rule({ id: "r1", strategy: "named", targetStaffId: "outsider", targetTeamId: "t1" })],
      candidates: [staff({ id: "outsider", teamIds: ["t2"] })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBe("outsider");
  });
});

describe("team scoping", () => {
  it("only considers members of the target team", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1", strategy: "least-loaded", targetTeamId: "demand" })],
      candidates: [
        staff({ id: "outsider", teamIds: ["content"] }),
        staff({ id: "insider", teamIds: ["demand"] }),
      ],
      lead: {},
      load: { outsider: 0, insider: 8 },
      now: NOW,
    });
    expect(decision.ownerId).toBe("insider");
    expect(decision.teamId).toBe("demand");
  });
});

describe("when nobody can take it", () => {
  it("returns an unowned decision rather than throwing", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1" })],
      candidates: [staff({ id: "a", status: "offboarded" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBeNull();
    expect(decision.ruleId).toBe("r1");
    expect(decision.reason).toMatch(/nobody is available/);
  });

  it("says so when no rule matched", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1", match: { city: "Dubai" } })],
      candidates: [staff({ id: "a" })],
      lead: { city: "Gurgaon" },
      load: {},
      now: NOW,
    });
    expect(decision.ownerId).toBeNull();
    expect(decision.ruleId).toBeNull();
    expect(decision.reason).toBe("no matching rule");
  });

  it("returns an unowned decision when there are no rules at all", () => {
    const decision = pickOwner({ rules: [], candidates: [staff({ id: "a" })], lead: {}, load: {}, now: NOW });
    expect(decision.ownerId).toBeNull();
  });

  it("returns an unowned decision when there are no candidates at all", () => {
    const decision = pickOwner({ rules: [rule({ id: "r1" })], candidates: [], lead: {}, load: {}, now: NOW });
    expect(decision.ownerId).toBeNull();
  });
});

describe("the decision carries its reasoning", () => {
  it("names the rule, so an audit row explains why this person got it", () => {
    const decision = pickOwner({
      rules: [rule({ id: "r1", name: "Gurgaon physics", strategy: "least-loaded" })],
      candidates: [staff({ id: "a" })],
      lead: {},
      load: {},
      now: NOW,
    });
    expect(decision.strategy).toBe("least-loaded");
    expect(decision.reason).toContain("Gurgaon physics");
  });
});

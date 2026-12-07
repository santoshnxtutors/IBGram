/**
 * How a new lead finds an owner.
 *
 * Deliberately pure: this module decides, it does not write. `pickOwner` takes
 * the candidate staff, the rules and the current load, and returns a decision —
 * so every strategy, every tie-break and every exclusion is testable without a
 * database, and the caller owns the transaction.
 *
 * The exclusions are the part worth getting right. A lead assigned to somebody
 * who has been offboarded is invisible work: it has an owner, so it never shows
 * up as unassigned, and that owner never opens the console again. The same goes
 * for a paused queue and an expired duty window — a routing engine that ignores
 * them is why operators stop trusting their inbox.
 */

/** A staff member as the router needs to see them. */
export type RoutingCandidate = {
  id: string;
  /** "active" | "paused" | "offboarded" — only active may receive work. */
  status: string;
  /** Set by "I'm on duty today". Null means no duty window has been declared. */
  onDutyUntil: Date | null;
  /** Explicitly stopped taking new work. */
  queuePaused: boolean;
  teamIds: readonly string[];
  /** Lowercased skills for skill-match: subjects, curricula, cities, languages. */
  skills: readonly string[];
};

/** The facets a rule may match on. An absent facet matches anything. */
export type RoutingMatch = {
  subject?: string;
  curriculum?: string;
  city?: string;
  language?: string;
  valueMin?: number;
  valueMax?: number;
};

export type RoutingStrategy = "round-robin" | "least-loaded" | "skill-match" | "named";

export type RoutingRuleInput = {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  match: RoutingMatch;
  strategy: RoutingStrategy;
  targetTeamId?: string | null;
  targetStaffId?: string | null;
};

/** The lead facets a rule is matched against. */
export type RoutableLead = {
  subject?: string | null;
  curriculum?: string | null;
  city?: string | null;
  language?: string | null;
  value?: number | null;
};

export type RoutingDecision = {
  ownerId: string | null;
  teamId: string | null;
  ruleId: string | null;
  strategy: RoutingStrategy | null;
  /** Why this landed where it did, recorded on the audit row. */
  reason: string;
};

/**
 * Case- and whitespace-insensitive comparison.
 *
 * A rule written as "Physics" must match a lead whose subject arrived from a
 * public form as "physics " — the alternative is a rule that silently never
 * fires, which looks identical to having no rule at all.
 */
function sameFacet(ruleValue: string | undefined, leadValue: string | null | undefined): boolean {
  if (ruleValue === undefined) return true; // absent facet matches anything
  const a = ruleValue.trim().toLowerCase();
  const b = (leadValue ?? "").trim().toLowerCase();
  return a === b;
}

/**
 * Does this rule apply to this lead?
 *
 * Every declared facet must match. A rule with an empty `match` is the
 * catch-all and matches everything, which is how the last rule in the list
 * stops a lead falling through unowned.
 */
export function ruleMatches(match: RoutingMatch, lead: RoutableLead): boolean {
  if (!sameFacet(match.subject, lead.subject)) return false;
  if (!sameFacet(match.curriculum, lead.curriculum)) return false;
  if (!sameFacet(match.city, lead.city)) return false;
  if (!sameFacet(match.language, lead.language)) return false;

  // A value band on a lead with no value does NOT match. An unvalued lead is
  // "not yet estimated", and treating that as zero would route every unknown
  // enquiry into the cheapest band.
  if (match.valueMin !== undefined || match.valueMax !== undefined) {
    if (lead.value === null || lead.value === undefined) return false;
    if (match.valueMin !== undefined && lead.value < match.valueMin) return false;
    // Exclusive upper bound, so adjacent bands written as [0,5000) and
    // [5000,∞) cannot both claim a lead worth exactly 5000.
    if (match.valueMax !== undefined && lead.value >= match.valueMax) return false;
  }

  return true;
}

/**
 * May this person be given new work right now?
 *
 * `onDutyUntil` is only consulted when it is set. Treating "never declared a
 * duty window" as off-duty would route nothing at all on a team that does not
 * use the duty feature.
 */
export function isAvailable(candidate: RoutingCandidate, now: Date): boolean {
  if (candidate.status !== "active") return false;
  if (candidate.queuePaused) return false;
  if (candidate.onDutyUntil !== null && candidate.onDutyUntil.getTime() <= now.getTime()) return false;
  return true;
}

/** Rules in evaluation order: enabled only, lowest `priority` number first. */
export function orderRules(rules: readonly RoutingRuleInput[]): RoutingRuleInput[] {
  return rules
    .filter((rule) => rule.enabled)
    // `id` as the final tie-break so two rules with equal priority evaluate in
    // a stable order rather than whatever the database happened to return.
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

/** The first enabled rule whose facets match, or null. */
export function selectRule(
  rules: readonly RoutingRuleInput[],
  lead: RoutableLead,
): RoutingRuleInput | null {
  for (const rule of orderRules(rules)) {
    if (ruleMatches(rule.match, lead)) return rule;
  }
  return null;
}

export type PickInput = {
  rules: readonly RoutingRuleInput[];
  candidates: readonly RoutingCandidate[];
  lead: RoutableLead;
  /** Open leads per staff id. Absent means zero. */
  load: Readonly<Record<string, number>>;
  /**
   * Owner of the previous lead routed by each rule, for round-robin. Absent
   * means "start at the beginning".
   */
  lastAssigned?: Readonly<Record<string, string>>;
  now: Date;
};

/**
 * Decide who owns this lead.
 *
 * Returns `ownerId: null` rather than throwing when nobody can take it — an
 * unowned lead is a visible problem the console can surface, whereas an
 * exception at ingestion would lose the enquiry entirely. Losing a lead the
 * public site already accepted is the worst outcome available here.
 */
export function pickOwner(input: PickInput): RoutingDecision {
  const { rules, candidates, lead, load, lastAssigned = {}, now } = input;

  const rule = selectRule(rules, lead);
  if (!rule) {
    return { ownerId: null, teamId: null, ruleId: null, strategy: null, reason: "no matching rule" };
  }

  // Narrowed to the rule's team first, then to who can actually take work.
  const inScope = rule.targetTeamId
    ? candidates.filter((c) => c.teamIds.includes(rule.targetTeamId!))
    : candidates;
  const available = inScope.filter((c) => isAvailable(c, now));

  const base = {
    teamId: rule.targetTeamId ?? null,
    ruleId: rule.id,
    strategy: rule.strategy,
  };

  if (rule.strategy === "named") {
    const named = candidates.find((c) => c.id === rule.targetStaffId);
    // A named target still has to be able to take work. Routing to an
    // offboarded person because a rule names them is exactly the invisible
    // work this module exists to prevent.
    if (!named || !isAvailable(named, now)) {
      return {
        ...base,
        ownerId: null,
        reason: named ? `named target ${named.id} is unavailable` : "named target not found",
      };
    }
    return { ...base, ownerId: named.id, reason: `named by rule "${rule.name}"` };
  }

  if (available.length === 0) {
    return { ...base, ownerId: null, reason: `rule "${rule.name}" matched but nobody is available` };
  }

  if (rule.strategy === "least-loaded") {
    const sorted = [...available].sort(
      (a, b) => (load[a.id] ?? 0) - (load[b.id] ?? 0) || a.id.localeCompare(b.id),
    );
    const winner = sorted[0]!;
    return {
      ...base,
      ownerId: winner.id,
      reason: `least loaded (${load[winner.id] ?? 0} open) under "${rule.name}"`,
    };
  }

  if (rule.strategy === "skill-match") {
    // Every facet the lead names that the candidate also lists. Ties break on
    // load, so the best-skilled-but-swamped operator does not take everything.
    const wanted = [lead.subject, lead.curriculum, lead.city, lead.language]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase());

    const scored = available.map((candidate) => {
      const skills = new Set(candidate.skills.map((s) => s.trim().toLowerCase()));
      return { candidate, score: wanted.filter((w) => skills.has(w)).length };
    });

    const best = Math.max(...scored.map((s) => s.score));
    // No candidate has any of the skills: fall through to least-loaded rather
    // than refusing. An owned lead beats a perfectly-matched unowned one.
    const pool = best === 0 ? scored : scored.filter((s) => s.score === best);
    const sorted = [...pool].sort(
      (a, b) =>
        (load[a.candidate.id] ?? 0) - (load[b.candidate.id] ?? 0) ||
        a.candidate.id.localeCompare(b.candidate.id),
    );
    const winner = sorted[0]!.candidate;
    return {
      ...base,
      ownerId: winner.id,
      reason:
        best === 0
          ? `no skill match under "${rule.name}", fell back to least loaded`
          : `skill match ${best}/${wanted.length} under "${rule.name}"`,
    };
  }

  // round-robin: continue from whoever this RULE last assigned to, so two rules
  // sharing a team keep independent positions and neither resets the other.
  const ordered = [...available].sort((a, b) => a.id.localeCompare(b.id));
  const previous = lastAssigned[rule.id];
  const previousIndex = previous ? ordered.findIndex((c) => c.id === previous) : -1;
  // -1 (first run, or the last owner is no longer available) starts at 0, which
  // is why this is `+ 1` on an index that may legitimately be -1.
  const winner = ordered[(previousIndex + 1) % ordered.length]!;
  return { ...base, ownerId: winner.id, reason: `round-robin under "${rule.name}"` };
}

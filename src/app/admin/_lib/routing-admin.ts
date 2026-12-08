import "server-only";

import { prisma } from "@/lib/db";
import { ruleMatches, type RoutingMatch, type RoutingStrategy } from "@/lib/leads/routing";

import { mutateAs } from "./audit";
import { requireCapability } from "./access";

/**
 * Managing the rules that decide who gets what.
 *
 * Kept out of `src/lib/leads/routing.ts` on purpose: that module is pure and
 * decides, this one is the admin surface and writes. Mixing them would drag
 * Prisma and the audit spine into the thing the routing tests import.
 *
 * Every write goes through `mutateAs`, so a rule change lands in the same
 * transaction as its audit row. A routing rule silently edited is a queue that
 * changes shape with no explanation — the operator whose leads stop arriving
 * has no way to find out why.
 */

export class RoutingAdminError extends Error {}

export const STRATEGIES: ReadonlyArray<{ value: RoutingStrategy; label: string; detail: string }> = [
  { value: "least-loaded", label: "Least loaded", detail: "Whoever has the fewest open leads." },
  { value: "round-robin", label: "Round robin", detail: "In turn, continuing from the last one." },
  { value: "skill-match", label: "Skill match", detail: "Best match on subject, curriculum, city or language." },
  { value: "named", label: "A named person", detail: "Always the same person, if they can take it." },
];

const STRATEGY_VALUES = new Set(STRATEGIES.map((s) => s.value));

/** The facets a rule may match on, and nothing else. */
const MATCH_KEYS = ["subject", "curriculum", "city", "language", "valueMin", "valueMax"] as const;

export type RuleInput = {
  name: string;
  priority: number;
  strategy: string;
  /** "leads" (new enquiries, the default) or "support" (support conversations). Set on create only. */
  surface?: string;
  match: Record<string, unknown>;
  targetTeamId?: string | null;
  targetStaffId?: string | null;
  enabled?: boolean;
};

/**
 * Narrow a submitted match object to the allow-listed facets.
 *
 * `Object.hasOwn`, because this arrives from a form: a submitted `__proto__`
 * key would otherwise read `Object.prototype` and put something unserialisable
 * into a Json column.
 */
export function cleanMatch(input: Record<string, unknown>): RoutingMatch {
  const out: Record<string, string | number> = {};
  for (const key of MATCH_KEYS) {
    if (!Object.hasOwn(input, key)) continue;
    const raw = input[key];
    if (raw === null || raw === undefined || raw === "") continue;

    if (key === "valueMin" || key === "valueMax") {
      const n = Number(raw);
      // A non-numeric band is dropped rather than stored. Storing NaN would
      // make every comparison false and the rule would silently match nothing.
      if (Number.isFinite(n)) out[key] = n;
      continue;
    }
    const text = String(raw).trim();
    if (text) out[key] = text;
  }
  return out as RoutingMatch;
}

function validate(input: RuleInput): { name: string; priority: number; strategy: RoutingStrategy; match: RoutingMatch } {
  const name = input.name?.trim() ?? "";
  if (name.length < 2) throw new RoutingAdminError("Give the rule a name of at least 2 characters.");

  if (!STRATEGY_VALUES.has(input.strategy as RoutingStrategy)) {
    throw new RoutingAdminError("Choose one of the four routing strategies.");
  }
  const strategy = input.strategy as RoutingStrategy;

  const priority = Number(input.priority);
  if (!Number.isFinite(priority) || priority < 0 || priority > 10_000) {
    throw new RoutingAdminError("Priority must be a number between 0 and 10000.");
  }

  if (strategy === "named" && !input.targetStaffId) {
    // A named rule with no name matches leads and then assigns nobody, which
    // reads as the router being broken rather than the rule being incomplete.
    throw new RoutingAdminError("A named rule needs somebody to name.");
  }

  const match = cleanMatch(input.match ?? {});
  if (match.valueMin !== undefined && match.valueMax !== undefined && match.valueMin >= match.valueMax) {
    throw new RoutingAdminError("The minimum value must be below the maximum.");
  }

  return { name, priority: Math.round(priority), strategy, match };
}

export async function createRule(input: RuleInput) {
  const ctx = await requireCapability("automation.manage");
  const clean = validate(input);
  const surface = input.surface === "support" ? "support" : "leads";
  // A support conversation has no subject, city or value, so a faceted
  // support rule would match nothing, silently. `src/lib/support/routing.ts`.
  if (surface === "support" && Object.keys(clean.match).length > 0) {
    throw new RoutingAdminError(
      "A support conversation has no subject, curriculum, city, language or value to match. Leave those blank.",
    );
  }

  return mutateAs(ctx, {
    action: "routing_rule.create",
    entityType: "RoutingRule",
    metadata: { name: clean.name, strategy: clean.strategy, surface },
    run: (tx) =>
      tx.routingRule.create({
        data: {
          name: clean.name,
          surface,
          priority: clean.priority,
          match: clean.match,
          strategy: clean.strategy,
          targetTeamId: input.targetTeamId || null,
          targetStaffId: input.targetStaffId || null,
          enabled: input.enabled ?? true,
        },
      }),
  });
}

export async function updateRule(id: string, input: RuleInput) {
  const ctx = await requireCapability("automation.manage");
  const clean = validate(input);

  const before = await prisma.routingRule.findUnique({ where: { id } });
  if (!before) throw new RoutingAdminError("That rule no longer exists.");
  if (before.surface === "support" && Object.keys(clean.match).length > 0) {
    throw new RoutingAdminError(
      "A support conversation has no subject, curriculum, city, language or value to match. Leave those blank.",
    );
  }

  return mutateAs(ctx, {
    action: "routing_rule.update",
    entityType: "RoutingRule",
    entityId: id,
    before,
    metadata: { name: clean.name, strategy: clean.strategy },
    run: (tx) =>
      tx.routingRule.update({
        where: { id },
        data: {
          name: clean.name,
          priority: clean.priority,
          match: clean.match,
          strategy: clean.strategy,
          targetTeamId: input.targetTeamId || null,
          targetStaffId: input.targetStaffId || null,
          enabled: input.enabled ?? true,
        },
      }),
  });
}

/**
 * Disable rather than delete.
 *
 * A deleted rule takes its history with it: the audit rows naming it as the
 * reason a lead went somewhere become dangling ids. Disabling keeps the record
 * and has the same effect on routing, which only ever reads `enabled: true`.
 */
export async function setRuleEnabled(id: string, enabled: boolean) {
  const ctx = await requireCapability("automation.manage");
  const before = await prisma.routingRule.findUnique({ where: { id } });
  if (!before) throw new RoutingAdminError("That rule no longer exists.");

  return mutateAs(ctx, {
    action: enabled ? "routing_rule.enable" : "routing_rule.disable",
    entityType: "RoutingRule",
    entityId: id,
    before,
    run: (tx) => tx.routingRule.update({ where: { id }, data: { enabled } }),
  });
}

export type PolicyInput = {
  name: string;
  stage: string;
  minutes: number;
  businessHoursOnly: boolean;
  escalateToId?: string | null;
  enabled?: boolean;
};

export async function upsertPolicy(input: PolicyInput) {
  const ctx = await requireCapability("automation.manage");

  const name = input.name?.trim() ?? "";
  if (name.length < 2) throw new RoutingAdminError("Give the policy a name.");
  const stage = input.stage?.trim() ?? "";
  if (!stage) throw new RoutingAdminError("Name the stage this policy clocks.");
  // Only the first-response clock exists: ingest stamps the "new" policy and leaving "new" stops it.
  if (stage !== "new") throw new RoutingAdminError('Only the first response (stage "new") is clocked; use a next action for later stages.');

  const minutes = Number(input.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 30) {
    throw new RoutingAdminError("Minutes must be between 1 and 43200 (30 days).");
  }

  const before = await prisma.slaPolicy.findUnique({
    where: { surface_stage: { surface: "leads", stage } },
  });

  return mutateAs(ctx, {
    action: before ? "sla_policy.update" : "sla_policy.create",
    entityType: "SlaPolicy",
    entityId: before?.id,
    before: before ?? undefined,
    metadata: { stage, minutes: Math.round(minutes) },
    run: (tx) =>
      tx.slaPolicy.upsert({
        where: { surface_stage: { surface: "leads", stage } },
        create: {
          name,
          surface: "leads",
          stage,
          minutes: Math.round(minutes),
          businessHoursOnly: input.businessHoursOnly,
          escalateToId: input.escalateToId || null,
          enabled: input.enabled ?? true,
        },
        update: {
          name,
          minutes: Math.round(minutes),
          businessHoursOnly: input.businessHoursOnly,
          escalateToId: input.escalateToId || null,
          enabled: input.enabled ?? true,
        },
      }),
  });
}

export type RulePreview = {
  ruleId: string | null;
  ruleName: string;
  strategy: string | null;
};

/**
 * Which rule a hypothetical lead would hit.
 *
 * The dry run the automation section asks for, in its simplest useful form: an
 * operator writing a rule can check it fires before a real enquiry proves it
 * does not. Reads nothing but the rule list — no lead is created.
 */
export async function previewRouting(lead: {
  subject?: string | null;
  curriculum?: string | null;
  city?: string | null;
  language?: string | null;
  value?: number | null;
}): Promise<RulePreview> {
  await requireCapability("automation.manage");

  const rules = await prisma.routingRule.findMany({
    where: { surface: "leads", enabled: true },
    orderBy: [{ priority: "asc" }, { id: "asc" }],
  });

  for (const rule of rules) {
    const match =
      rule.match && typeof rule.match === "object" && !Array.isArray(rule.match)
        ? (rule.match as RoutingMatch)
        : {};
    if (ruleMatches(match, lead)) {
      return { ruleId: rule.id, ruleName: rule.name, strategy: rule.strategy };
    }
  }
  return { ruleId: null, ruleName: "No rule matches — the lead would arrive unassigned.", strategy: null };
}

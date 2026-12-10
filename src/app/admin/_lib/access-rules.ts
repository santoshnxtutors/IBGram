/**
 * The hierarchy rules: who may change whose access, and to what.
 *
 * Pure — no database, no React — so every rule is unit-tested on its own
 * (`access-rules.test.ts`). `staff.ts` loads the rows and calls these; the
 * screens call the same functions to decide which controls to offer, so a
 * button is never shown for a change the server would refuse.
 *
 * Every refusal is a sentence the person can act on, or null for "allowed".
 */

import {
  type Capability,
  type DataReach,
  type StaffLevelName,
  CAPABILITY_LABELS,
  REACH_LABELS,
  LEVEL_INFO,
  containsFinance,
  isCapability,
  isFinanceCapability,
  outranks,
} from "./capabilities";
import { type ScopeRef, type ScopeRow, isUnscoped, isWithinScope } from "./scope";

export type StaffNode = { staffId: string; level: StaffLevelName; reportsToId: string | null; status?: string };

export type AccessActor = {
  staffId: string;
  level: StaffLevelName;
  capabilities: ReadonlySet<Capability>;
  /** Their own record reach; absent reads as "all". */
  reach?: { mode: DataReach } | null;
  /** Their own territory scope rows; absent reads as unscoped. */
  scopes?: readonly ScopeRow[];
};

export const SELF_EDIT_REFUSAL = "You can't change your own access. Ask your manager or a Super Admin.";
export const FINANCE_REFUSAL = "Only a Super Admin (L0) can give finance access.";

/**
 * Everyone below `managerId` in the reporting line: direct reports, their
 * reports, and so on. A loop already in the data cannot spin this forever.
 */
export function reportingLine(nodes: readonly Pick<StaffNode, "staffId" | "reportsToId">[], managerId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.reportsToId) continue;
    const list = childrenOf.get(node.reportsToId) ?? [];
    list.push(node.staffId);
    childrenOf.set(node.reportsToId, list);
  }
  const line = new Set<string>();
  const queue = [...(childrenOf.get(managerId) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (next === managerId || line.has(next)) continue;
    line.add(next);
    queue.push(...(childrenOf.get(next) ?? []));
  }
  return line;
}

/**
 * May `actor` change `target`'s access at all (level, role, grants, reach,
 * territory, manager, pause, offboard)?
 *
 *   - Nobody changes their own access, L0 included: a Super Admin who could
 *     edit themselves could also lock themselves out.
 *   - L0 may act on anyone, other L0s included.
 *   - Everyone else acts only on people below their own level.
 *   - L1 may act on anyone below L1.
 *   - L2 acts only on their own team: people in their reporting line, or on a
 *     team they lead. `team` is the set of those ids.
 */
export function manageRefusal(
  actor: Pick<AccessActor, "staffId" | "level">,
  target: Pick<StaffNode, "staffId" | "level">,
  team: ReadonlySet<string>,
): string | null {
  if (actor.staffId === target.staffId) return SELF_EDIT_REFUSAL;
  if (actor.level === "owner") return null;
  if (!outranks(actor.level, target.level)) {
    return `You can only manage people below your own level (${LEVEL_INFO[actor.level].code}).`;
  }
  if (actor.level === "lead") return null;
  if (!team.has(target.staffId)) return "You can only manage people in your own team — the people who report to you.";
  return null;
}

/** May `actor` set a person's level to `next`? Assumes `manageRefusal` already passed. */
export function levelRefusal(
  actor: Pick<AccessActor, "level">,
  current: StaffLevelName,
  next: StaffLevelName,
  activeOwnerCount: number,
): string | null {
  if (next === "viewer") return "Pick L0, L1, L2 or L3. For look-only access, give the Read only role.";
  if (actor.level === "owner") {
    if (current === "owner" && next !== "owner" && activeOwnerCount <= 1) {
      return "This is the last Super Admin. Make someone else L0 first.";
    }
    return null;
  }
  if (!outranks(actor.level, next)) return `You can only set a level below your own (${LEVEL_INFO[actor.level].code}).`;
  return null;
}

/**
 * Would moving this person to `next` turn the reporting line upside down?
 * Their manager must stay above them and they must stay above their reports,
 * the same rule `managerRefusal` holds a manager change to.
 */
export function levelLineRefusal(nodes: readonly StaffNode[], staffId: string, next: StaffLevelName): string | null {
  const here = (node: StaffNode | undefined) => node && node.status !== "offboarded";
  const person = nodes.find((node) => node.staffId === staffId);
  const manager = nodes.find((node) => node.staffId === person?.reportsToId);
  if (here(manager) && !outranks(manager!.level, next)) {
    return `Their manager is not above ${LEVEL_INFO[next].code}. Give them a more senior manager first.`;
  }
  const reports = nodes.filter((node) => node.reportsToId === staffId && here(node) && !outranks(next, node.level));
  if (reports.length > 0) {
    const who = reports.length === 1 ? "1 person who reports to them is" : `${reports.length} people who report to them are`;
    return `${who} not below ${LEVEL_INFO[next].code}. Move them to another manager first.`;
  }
  return null;
}

/** Capabilities in `wanted` that `actor` does not hold. */
function beyond(actor: AccessActor, wanted: readonly string[]): string[] {
  return wanted.filter((capability) => isCapability(capability) && !actor.capabilities.has(capability));
}

function namesOf(capabilities: readonly string[]): string {
  return capabilities.map((c) => CAPABILITY_LABELS[c as Capability] ?? c).join(", ");
}

/**
 * May `actor` make a level change that takes this person's access from
 * `before` to `after`? A higher ceiling switches on role or grant capabilities
 * the old level clipped, and a role-less person moves to a bigger standard
 * role: both are giving access, so the giving rules apply to what is gained.
 */
export function levelGainRefusal(
  actor: AccessActor,
  before: ReadonlySet<Capability>,
  after: ReadonlySet<Capability>,
): string | null {
  if (actor.level === "owner") return null;
  const gained = [...after].filter((capability) => !before.has(capability));
  if (containsFinance(gained)) return FINANCE_REFUSAL;
  const missing = beyond(actor, gained);
  if (missing.length > 0) return `You can only give access you hold yourself. At that level they would also get: ${namesOf(missing)}.`;
  return null;
}

/**
 * May `actor` give someone this role? L0 may give any live role. Anyone else:
 * never a role with finance in it, and only a role whose every capability they
 * hold themselves — delegation never goes above the giver's own authority.
 */
export function roleRefusal(
  actor: AccessActor,
  role: { capabilities: readonly string[]; archivedAt?: Date | string | null },
): string | null {
  if (role.archivedAt) return "That role is archived. Pick a live one.";
  if (actor.level === "owner") return null;
  if (containsFinance(role.capabilities)) return FINANCE_REFUSAL;
  const missing = beyond(actor, role.capabilities);
  if (missing.length > 0) return `You can only give access you hold yourself. This role also includes: ${namesOf(missing)}.`;
  return null;
}

/**
 * May `actor` add (allow) or block (deny) this capability on someone?
 * Blocking only takes access away, so anyone who may manage the person may do
 * it; giving follows the same rules as a role.
 */
export function grantRefusal(actor: AccessActor, capability: string, effect: "allow" | "deny"): string | null {
  if (!isCapability(capability)) return "That is not a known permission.";
  if (effect === "deny") return null;
  if (actor.level === "owner") return null;
  if (isFinanceCapability(capability)) return FINANCE_REFUSAL;
  if (!actor.capabilities.has(capability)) return "You can only give access you hold yourself.";
  return null;
}

const REACH_RANK: Record<DataReach, number> = { own: 0, team: 1, all: 2 };

/**
 * May `actor` set someone's record reach to `next`? Below L0, never wider
 * than the actor's own: a manager who sees their team's leads cannot hand
 * someone every lead in the company.
 */
export function reachRefusal(actor: Pick<AccessActor, "level" | "reach">, next: DataReach): string | null {
  if (actor.level === "owner") return null;
  const own = actor.reach?.mode ?? "all";
  if (REACH_RANK[next] > REACH_RANK[own]) {
    return `You can only give record access as wide as your own (${REACH_LABELS[own].toLowerCase()}).`;
  }
  return null;
}

/**
 * May `actor` add this place to someone's territory? Scopes add up, so below
 * L0 a territory-bound actor may only hand out places inside their own.
 * ponytail: no ancestors are looked up, so a city-scoped actor cannot add an
 * area inside that city (fails closed); resolve ancestors if that is needed.
 */
export function scopeRefusal(actor: Pick<AccessActor, "level" | "scopes">, place: ScopeRef): string | null {
  const own = actor.scopes ?? [];
  if (actor.level === "owner" || isUnscoped(own) || isWithinScope(own, place)) return null;
  return "You can only give access to places inside your own territory.";
}

/** Roles are created, renamed, re-shaped and archived by a Super Admin only. */
export function roleEditRefusal(actor: Pick<AccessActor, "level">): string | null {
  return actor.level === "owner" ? null : "Only a Super Admin (L0) can create or change roles.";
}

/**
 * May `newManagerId` be this person's manager? Not themselves, not someone who
 * already reports to them (a loop), and someone more senior than them, so the
 * reporting line runs the same way as the levels.
 */
export function managerRefusal(
  nodes: readonly StaffNode[],
  staffId: string,
  newManagerId: string,
): string | null {
  if (newManagerId === staffId) return "Nobody can be their own manager.";
  const byId = new Map(nodes.map((node) => [node.staffId, node]));
  const person = byId.get(staffId);
  const manager = byId.get(newManagerId);
  if (!person) return "That person no longer exists.";
  if (!manager || manager.status === "offboarded") return "Pick a manager from the list: that person no longer works here.";
  if (reportingLine(nodes, staffId).has(newManagerId)) {
    return "That would make a loop: the manager you picked already reports to this person.";
  }
  if (!outranks(manager.level, person.level)) {
    return `A manager must be more senior than the person reporting to them. Pick someone above ${LEVEL_INFO[person.level].code}.`;
  }
  return null;
}

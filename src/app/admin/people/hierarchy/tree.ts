/**
 * The org chart's reporting tree, from StaffMember.reportsToId.
 *
 * Pure, so the awkward cases are unit-tested (`__tests__/tree.test.ts`): a loop
 * in the data (A reports to B, B reports to A) must neither hang the page nor
 * drop the people in it, and someone whose manager has left must still appear.
 */

import { LEVEL_INFO, LEVEL_RANK, type StaffLevelName } from "../../_lib/capabilities";

export type OrgPerson = {
  staffId: string;
  name: string;
  level: StaffLevelName;
  reportsToId: string | null;
  status: string;
};

export type OrgNode<P extends OrgPerson> = { person: P; reports: Array<OrgNode<P>> };

/** "Asha Rao", or the username when no name is on file. */
export function staffName(person: { firstName: string | null; lastName: string | null; username: string }): string {
  return [person.firstName, person.lastName].filter(Boolean).join(" ") || person.username;
}

/** What the Role column says: the role, or the built-in standard for their level when they hold none. */
export function roleText(person: { level: StaffLevelName; roleName: string | null }): string {
  if (person.level === "owner") return "All access";
  // No role (legacy rows, and everyone before the phase17 migration) is the
  // copy of the standard role built into the code, not the editable role row,
  // so the label must not name that row.
  return person.roleName ?? `Built-in standard for ${LEVEL_INFO[person.level].code}`;
}

/** Most senior first, then by name. */
function bySeniority(a: OrgPerson, b: OrgPerson): number {
  return LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.name.localeCompare(b.name);
}

/**
 * Everyone who has not been offboarded, each exactly once, under their manager.
 *
 *   - No manager, or a manager who is offboarded or missing: a root.
 *   - A loop in the data is broken at its most senior person, who becomes a
 *     root, so nobody in it disappears from the chart.
 *   - Roots and every list of reports run by level, then name.
 */
export function buildOrgTree<P extends OrgPerson>(people: readonly P[]): Array<OrgNode<P>> {
  const active = people.filter((person) => person.status !== "offboarded");
  const byId = new Map(active.map((person) => [person.staffId, person]));

  const reportsOf = new Map<string, P[]>();
  const roots: P[] = [];
  for (const person of active) {
    const managerId = person.reportsToId;
    if (managerId && managerId !== person.staffId && byId.has(managerId)) {
      reportsOf.set(managerId, [...(reportsOf.get(managerId) ?? []), person]);
    } else {
      roots.push(person);
    }
  }

  const placed = new Set<string>();
  const grow = (person: P): OrgNode<P> => {
    placed.add(person.staffId);
    const reports = (reportsOf.get(person.staffId) ?? []).filter((r) => !placed.has(r.staffId)).sort(bySeniority);
    return { person, reports: reports.map(grow) };
  };

  const tree = [...roots].sort(bySeniority).map(grow);

  // Anyone not placed yet sits in a loop, or below one: no root reaches them.
  // Walk up their managers until someone repeats; from there on is the loop.
  for (const person of [...active].sort(bySeniority)) {
    if (placed.has(person.staffId)) continue;
    const walk: P[] = [];
    let at: P | undefined = person;
    while (at && !walk.includes(at)) {
      walk.push(at);
      at = at.reportsToId ? byId.get(at.reportsToId) : undefined;
    }
    const loop = at ? walk.slice(walk.indexOf(at)) : walk;
    tree.push(grow([...loop].sort(bySeniority)[0]!));
  }

  return tree.sort((a, b) => bySeniority(a.person, b.person));
}

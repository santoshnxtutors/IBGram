import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { MetricRail, Panel } from "../../_ui/page-shell";
import { requireCapability } from "../../_lib/access";
import { ASSIGNABLE_LEVELS, LEVEL_INFO, levelLabel } from "../../_lib/capabilities";
import { listStaff, type StaffSummary } from "../../_lib/staff";
import { LevelBadge, StaffStatus } from "./badges";
import { buildOrgTree, roleText, staffName, type OrgNode, type OrgPerson } from "./tree";

export const dynamic = "force-dynamic";
export const metadata = { title: "Org chart | IB Gram Admin" };

type Person = OrgPerson & { role: string; teams: string };

/**
 * Who reports to whom. Read-only: a manager is set on the person's own page,
 * where the hierarchy rules decide who may change it.
 */
export default async function OrgChartPage() {
  await requireCapability("people.view");

  let staff: StaffSummary[] = [];
  let loadError: string | null = null;
  try {
    staff = await listStaff();
  } catch (error) {
    console.error("[admin/people/hierarchy] could not load staff:", error);
    loadError = "The org chart could not be loaded. Try again in a minute.";
  }

  const people: Person[] = staff.map((s) => ({
    staffId: s.staffId,
    name: staffName(s),
    level: s.level,
    reportsToId: s.reportsToId,
    status: s.status,
    role: roleText(s),
    teams: s.teams.map((team) => team.name).join(", "),
  }));
  const tree = buildOrgTree(people);
  const rolesReady = staff.every((s) => s.rolesReady !== false);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Org chart"
        description="Who reports to whom. A manager runs the people below them; change someone's manager from their profile."
        actions={
          <Link
            href="/admin/people"
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
          >
            All people
          </Link>
        }
      />

      <MetricRail
        metrics={ASSIGNABLE_LEVELS.map((level) => ({
          label: levelLabel(level),
          // The legacy view-only level reads as L3, so it counts there.
          value: people.filter((p) => LEVEL_INFO[p.level].code === LEVEL_INFO[level].code).length,
        }))}
      />

      {!rolesReady && (
        <p className="mb-4" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          Roles are not set up on this database yet, so everyone has their level&apos;s default access.
        </p>
      )}

      {loadError ? (
        <p role="alert" className="font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)" }}>
          {loadError}
        </p>
      ) : tree.length === 0 ? (
        <AdminEmptyState title="Nobody here yet" detail="Add people from People & access, then set who they report to." />
      ) : (
        <Panel>
          <Branch nodes={tree} label="Everyone, by who they report to" />
        </Panel>
      )}
    </AdminShell>
  );
}

/** One level of the tree as a plain nested list, so a screen reader announces the depth. */
function Branch({ nodes, label, nested = false }: { nodes: Array<OrgNode<Person>>; label: string; nested?: boolean }) {
  return (
    <ul
      aria-label={label}
      className={nested ? "ml-2 border-l pl-4" : undefined}
      style={nested ? { borderColor: "var(--ac-line)" } : undefined}
    >
      {nodes.map(({ person, reports }) => (
        <li key={person.staffId}>
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
          >
            <Link
              href={`/admin/people/${encodeURIComponent(person.staffId)}`}
              className="font-semibold underline-offset-2 hover:underline"
              style={{ color: "var(--ac-ink)" }}
            >
              {person.name}
            </Link>
            <LevelBadge level={person.level} />
            <span>{person.role}</span>
            {person.teams && (
              <span style={{ color: "var(--ac-ink-3)" }}>
                <span className="sr-only">Teams: </span>
                {person.teams}
              </span>
            )}
            <StaffStatus status={person.status} />
          </div>
          {reports.length > 0 && <Branch nodes={reports} label={`Reports to ${person.name}`} nested />}
        </li>
      ))}
    </ul>
  );
}

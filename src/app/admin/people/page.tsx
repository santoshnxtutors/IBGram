import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminButtonLink } from "../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { PersonChip, Timestamp } from "../_ui/marks";
import { MetricRail } from "../_ui/page-shell";
import { requireCapability } from "../_lib/access";
import { loadInspectorRecord } from "../_lib/inspector";
import { activeViewIdFrom } from "../_lib/saved-views";
import { getSurface } from "../_lib/surfaces";
import { FilterChips } from "../_ui/FilterChips";
import { FilterButton } from "../_ui/FilterSheet";
import { Inspector, InspectorLink } from "../_ui/Inspector";
import { FILTER_PARAM, parseFilters, serialiseFilters, toPrismaWhere, validateFilters } from "../_ui/ledger-filters";
import { buildHref } from "../_ui/ledger-state";
import { SurfaceViewTabs } from "../_ui/SurfaceViewTabs";
import { listStaff, type StaffSummary } from "../_lib/staff";
import {
  ASSIGNABLE_LEVELS,
  LEVEL_INFO,
  LEVEL_RANK,
  REACH_LABELS,
  isFinanceCapability,
  isGrantActive,
  levelLabel,
} from "../_lib/capabilities";
import { isUnscoped } from "../_lib/scope";
import { EveryoneSearch, findEveryone, type PersonHit } from "./everyone";
import { LevelBadge, StaffStatus } from "./hierarchy/badges";
import { roleText, staffName } from "./hierarchy/tree";

export const dynamic = "force-dynamic";

const PEOPLE_FIELDS = getSurface("people")?.filterFields ?? [];

const SECONDARY_LINK =
  "rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold";
const SECONDARY_STYLE = { borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" };

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function columns(
  managerOf: (s: StaffSummary) => string,
  extras: (s: StaffSummary) => string,
): Array<LedgerColumn<StaffSummary>> {
  return [
    {
      key: "person",
      header: "Person",
      primary: true,
      // The row link (getRowHref below) opens the inspector and keeps the filter and view.
      cell: (s) => <PersonChip name={staffName(s)} detail={s.jobTitle ?? s.email} photoUrl={s.photoUrl} />,
    },
    { key: "level", header: "Level", cell: (s) => <LevelBadge level={s.level} /> },
    { key: "role", header: "Role", cell: (s) => roleText(s) },
    { key: "reach", header: "Record reach", cell: (s) => REACH_LABELS[s.dataReach] },
    { key: "reportsTo", header: "Reports to", cell: managerOf },
    {
      key: "scope",
      header: "Territory",
      hideOnMobile: true,
      cell: (s) =>
        isUnscoped(s.scopes) ? (
          <span style={{ color: "var(--ac-ink-3)" }}>Everywhere</span>
        ) : (
          s.scopes
            .filter((scope) => !scope.endedAt)
            .map((scope) => `${scope.kind}:${scope.refId}`)
            .join(", ") || <span style={{ color: "var(--ac-danger)" }}>All expired</span>
        ),
    },
    { key: "teams", header: "Teams", hideOnMobile: true, cell: (s) => s.teams.map((t) => t.name).join(", ") || "—" },
    // In words, never only the row's colour (WCAG 1.4.1), so shown on mobile too.
    { key: "extras", header: "Extras / blocks", cell: extras },
    { key: "seen", header: "Last seen", hideOnMobile: true, cell: (s) => <Timestamp value={s.lastSeenAt} /> },
    { key: "status", header: "Status", cell: (s) => <StaffStatus status={s.status} /> },
  ];
}

export default async function AdminPeoplePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // 404 rather than 403: someone without people.view must not learn this exists.
  const viewer = await requireCapability("people.view");
  const mayManage = viewer.capabilities.has("access.manage");
  const query = await searchParams;
  // `?inspect=<staffId>` opens the side panel; the full record is linked from it.
  const inspectId = typeof query.inspect === "string" ? query.inspect : null;
  const inspected = inspectId
    ? await loadInspectorRecord({ surface: "people", id: inspectId }).catch(() => null)
    : null;

  // A saved view's (or the filter sheet's) clauses, validated against the people surface.
  const clauses = validateFilters(parseFilters(query[FILTER_PARAM]), PEOPLE_FIELDS);
  // The plain level and role filters above the list.
  const level = ASSIGNABLE_LEVELS.find((l) => l === single(query.level)) ?? null;
  const role = single(query.role);

  // Everyone, offboarded too, so "Reports to" can name a manager the filter hides.
  let everyone: StaffSummary[] = [];
  let staff: StaffSummary[] = [];
  let loadError: string | null = null;
  try {
    const [all, matched] = await Promise.all([
      listStaff({ includeOffboarded: true }),
      clauses.length > 0
        ? listStaff({
            where: toPrismaWhere(clauses, PEOPLE_FIELDS),
            // Filtering by status is asking about offboarded people too.
            includeOffboarded: clauses.some((clause) => clause.key === "status"),
          })
        : null,
    ]);
    everyone = all;
    staff = matched ?? all.filter((s) => s.status !== "offboarded");
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the staff directory.";
  }

  const rolesReady = everyone.every((s) => s.rolesReady !== false);
  // The roles somebody holds: a filter on a role nobody has would only ever be empty.
  const heldRoles = [
    ...new Map(everyone.flatMap((s) => (s.roleId ? [[s.roleId, s.roleName ?? s.roleId] as const] : []))).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  const listed = staff.filter(
    (s) =>
      // L3 includes the legacy view-only level.
      (!level || LEVEL_INFO[s.level].code === LEVEL_INFO[level].code) &&
      // "Built-in standard" is someone with no role of their own: a Super Admin needs none.
      (!role || !rolesReady || (role === "none" ? !s.roleId && s.level !== "owner" : s.roleId === role)),
  );

  const byId = new Map(everyone.map((s) => [s.staffId, s]));
  const managerOf = (s: StaffSummary) => {
    const manager = s.reportsToId ? byId.get(s.reportsToId) : undefined;
    if (!manager) return "—";
    return manager.status === "offboarded" ? `${staffName(manager)} (left)` : staffName(manager);
  };

  // `?q=` searches the students, tutors and parents, who are not in the staff ledger.
  const search = typeof query.q === "string" ? query.q.trim() : "";
  let hits: PersonHit[] = [];
  let searchError: string | null = null;
  if (search) {
    try {
      hits = await findEveryone(viewer, search);
    } catch (error) {
      console.error("[admin/people] search failed:", error);
      searchError = "The search could not be run. The staff list below is unaffected.";
    }
  }

  const active = everyone.filter((s) => s.status !== "offboarded");
  const atLevel = (code: string) => active.filter((s) => LEVEL_INFO[s.level].code === code).length;
  const grants = liveGrants(everyone, viewer.level === "owner" || viewer.capabilities.has("money.view"));
  const withGrants = active.filter((s) => grants.of(s).length > 0).length;
  const expiringSoon = active.filter(grants.expiringSoon).length;
  const extras = (s: StaffSummary) => {
    const blocks = grants.of(s).filter((g) => g.effect === "deny").length;
    const given = grants.of(s).length - blocks;
    return [given && `${given} extra`, blocks && `${blocks} blocked`].filter(Boolean).join(", ") || "—";
  };
  const filtered = clauses.length > 0 || Boolean(level) || Boolean(role);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="People & access"
        description="Search for any student, tutor or parent. The list below is everyone who signs in to the console: their level, role, whose records they see and who they report to."
        actions={
          <>
            <Link href="/admin/people/hierarchy" className={SECONDARY_LINK} style={SECONDARY_STYLE}>
              Org chart
            </Link>
            {mayManage && (
              <Link href="/admin/system/roles" className={SECONDARY_LINK} style={SECONDARY_STYLE}>
                Roles &amp; levels
              </Link>
            )}
            {mayManage && viewer.capabilities.has("people.add") && <AdminButtonLink href="/admin/people/add">Add a person</AdminButtonLink>}
          </>
        }
      />

      <EveryoneSearch query={search} hits={hits} error={searchError} />

      <MetricRail
        metrics={[
          ...ASSIGNABLE_LEVELS.map((l) => ({
            label: levelLabel(l),
            value: atLevel(LEVEL_INFO[l].code),
            href: buildHref("/admin/people", query, { level: level === l ? null : l, inspect: null }),
            active: level === l,
          })),
          { label: "Grants & blocks", value: withGrants },
          { label: "Expiring in 7d", value: expiringSoon },
        ]}
      />

      {!rolesReady && (
        <p className="mb-4" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          Roles are not set up on this database yet, so everyone has their level&apos;s default access.
        </p>
      )}

      <Ledger
        caption="Staff and access"
        columns={columns(managerOf, extras)}
        rows={[...listed].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level])}
        getRowKey={(s) => s.staffId}
        getRowHref={(s) => buildHref("/admin/people", query, { inspect: s.staffId })}
        getRowState={(s) => (s.status !== "active" ? "danger" : grants.of(s).length > 0 ? "attention" : "idle")}
        error={loadError}
        toolbar={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SurfaceViewTabs
              surface="people"
              surfacePath="/admin/people"
              allLabel="Everyone"
              activeViewId={activeViewIdFrom(query)}
              filters={serialiseFilters(clauses)}
              sort={[]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <LevelRoleFilter query={query} level={level} role={role} roles={rolesReady ? heldRoles : null} />
              <FilterButton fields={PEOPLE_FIELDS} clauses={clauses} basePath="/admin/people" query={query} />
            </div>
          </div>
        }
        banner={<FilterChips clauses={clauses} fields={PEOPLE_FIELDS} basePath="/admin/people" query={query} />}
        empty={
          filtered
            ? { title: "Nobody matches this filter", detail: "Clear a filter above to see everyone." }
            : {
                title: "No staff records yet",
                detail:
                  "Run scripts/staff/migrate-admin-users.ts --write to bring the existing admin accounts across, then add people here.",
              }
        }
      />

      {inspectId && (
        <Inspector
          record={inspected}
          basePath="/admin/people"
          query={query}
          actions={
            inspected ? (
              <InspectorLink href={`/admin/people/${encodeURIComponent(inspected.id)}`}>Open the full record</InspectorLink>
            ) : undefined
          }
        />
      )}
    </AdminShell>
  );
}

export const metadata = { title: "People & access | IB Gram Admin" };

/**
 * Level and role as a plain GET form, so a filtered list is a link and works
 * without JavaScript. Every other param rides along, so a saved view or the
 * filter sheet's clauses survive it.
 */
function LevelRoleFilter({
  query,
  level,
  role,
  roles,
}: {
  query: Record<string, string | string[] | undefined>;
  level: string | null;
  role: string;
  /** Null before roles exist: there is nothing to filter by. */
  roles: Array<readonly [string, string]> | null;
}) {
  const carried = Object.keys(query)
    .filter((key) => !["level", "role", "inspect", "page"].includes(key))
    .flatMap((key) => (single(query[key]) ? [[key, single(query[key])] as const] : []));
  const label = "flex items-center gap-1.5 text-[length:var(--ac-text-xs)] font-semibold";
  const field = "h-9 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)] font-normal";
  const fieldStyle = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

  return (
    <form method="get" action="/admin/people" className="flex flex-wrap items-center gap-2" aria-label="Filter by level and role">
      {carried.map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <label className={label} style={{ color: "var(--ac-ink-2)" }}>
        Level
        <select name="level" defaultValue={level ?? ""} className={field} style={fieldStyle}>
          <option value="">All levels</option>
          {ASSIGNABLE_LEVELS.map((l) => (
            <option key={l} value={l}>
              {levelLabel(l)}
            </option>
          ))}
        </select>
      </label>
      {roles && (
        <label className={label} style={{ color: "var(--ac-ink-2)" }}>
          Role
          <select name="role" defaultValue={role} className={field} style={fieldStyle}>
            <option value="">All roles</option>
            <option value="none">Built-in standard</option>
            {roles.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="submit" className={field} style={fieldStyle}>
        Filter
      </button>
      {(level || role) && (
        <Link
          href={buildHref("/admin/people", query, { level: null, role: null, inspect: null })}
          className="text-[length:var(--ac-text-xs)] font-semibold underline"
          style={{ color: "var(--ac-ink-2)" }}
        >
          Clear
        </Link>
      )}
    </form>
  );
}

/**
 * Each person's live extras and blocks, counted as Roles & levels counts them:
 * expired grants confer nothing, and a grant on an L0 changes nothing. Finance
 * grants are left out for a viewer who may not see money, as on the record.
 *
 * Outside the component because reading the clock during render is impure —
 * the same rule that caught the Ledger's timestamp helper in Phase 0.
 */
function liveGrants(staff: StaffSummary[], seesFinance: boolean, now: Date = new Date()) {
  const horizon = now.getTime() + 7 * 86_400_000;
  const live = new Map(
    staff.map((s) => [
      s.staffId,
      s.level === "owner"
        ? []
        : s.grants.filter((g) => isGrantActive(g, now) && (seesFinance || !isFinanceCapability(g.capability))),
    ]),
  );
  const of = (s: StaffSummary) => live.get(s.staffId) ?? [];
  return { of, expiringSoon: (s: StaffSummary) => of(s).some((g) => g.expiresAt && g.expiresAt.getTime() < horizon) };
}

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminButtonLink } from "../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { PersonChip, StatusDot, Timestamp } from "../_ui/marks";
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
import { LEVEL_RANK } from "../_lib/capabilities";
import { isUnscoped } from "../_lib/scope";
import { EveryoneSearch, findEveryone, type PersonHit } from "./everyone";

export const dynamic = "force-dynamic";

const PEOPLE_FIELDS = getSurface("people")?.filterFields ?? [];

const LEVEL_TONE = {
  owner: "danger",
  lead: "warn",
  manager: "info",
  operator: "ok",
  viewer: "idle",
} as const;

const COLUMNS: Array<LedgerColumn<StaffSummary>> = [
  {
    key: "person",
    header: "Person",
    primary: true,
    // The row link (getRowHref below) opens the inspector and keeps the filter and view.
    cell: (s) => (
      <PersonChip
        name={[s.firstName, s.lastName].filter(Boolean).join(" ") || s.username}
        detail={s.jobTitle ?? s.email}
        photoUrl={s.photoUrl}
      />
    ),
  },
  {
    key: "level",
    header: "Level",
    cell: (s) => <StatusDot tone={LEVEL_TONE[s.level]} label={s.level} />,
  },
  {
    key: "capabilities",
    header: "Capabilities",
    align: "right",
    cell: (s) => s.capabilities.length,
  },
  {
    key: "grants",
    header: "Extra grants",
    align: "right",
    cell: (s) => s.grants.length || "—",
  },
  {
    key: "scope",
    header: "Scope",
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
  { key: "teams", header: "Teams", cell: (s) => s.teams.map((t) => t.name).join(", ") || "—" },
  { key: "seen", header: "Last seen", cell: (s) => <Timestamp value={s.lastSeenAt} /> },
  {
    key: "status",
    header: "Status",
    cell: (s) => (
      <StatusDot
        tone={s.status === "active" ? "ok" : s.status === "paused" ? "warn" : "danger"}
        label={s.status}
      />
    ),
  },
];

export default async function AdminPeoplePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // 404 rather than 403: someone without people.view must not learn this exists.
  const viewer = await requireCapability("people.view");
  const query = await searchParams;
  // `?inspect=<staffId>` opens the side panel; the full record is linked from it.
  const inspectId = typeof query.inspect === "string" ? query.inspect : null;
  const inspected = inspectId
    ? await loadInspectorRecord({ surface: "people", id: inspectId }).catch(() => null)
    : null;

  // A saved view's (or the filter sheet's) clauses, validated against the people surface.
  const clauses = validateFilters(parseFilters(query[FILTER_PARAM]), PEOPLE_FIELDS);

  let staff: StaffSummary[] = [];
  let loadError: string | null = null;
  try {
    staff = await listStaff(
      clauses.length > 0
        ? // Filtering by status is asking about offboarded people too.
          { where: toPrismaWhere(clauses, PEOPLE_FIELDS), includeOffboarded: clauses.some((clause) => clause.key === "status") }
        : {},
    );
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the staff directory.";
  }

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

  const byLevel = (level: StaffSummary["level"]) => staff.filter((s) => s.level === level).length;
  const withExtraGrants = staff.filter((s) => s.grants.length > 0).length;
  const expiringSoon = countExpiringSoon(staff);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="People & access"
        description="Search for any student, tutor or parent. The list below is everyone who signs in to the console: their level, extra capabilities, and where they may act."
        actions={<AdminButtonLink href="/admin/people/add">Add a person</AdminButtonLink>}
      />

      <EveryoneSearch query={search} hits={hits} error={searchError} />

      <MetricRail
        metrics={[
          { label: "Owners", value: byLevel("owner") },
          { label: "Leads", value: byLevel("lead") },
          { label: "Managers", value: byLevel("manager") },
          { label: "Operators", value: byLevel("operator") },
          { label: "Extra grants", value: withExtraGrants },
          { label: "Expiring in 7d", value: expiringSoon },
        ]}
      />

      <Ledger
        caption="Staff and access"
        columns={COLUMNS}
        rows={[...staff].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level])}
        getRowKey={(s) => s.staffId}
        getRowHref={(s) => buildHref("/admin/people", query, { inspect: s.staffId })}
        getRowState={(s) =>
          s.status !== "active" ? "danger" : s.grants.length > 0 ? "attention" : "idle"
        }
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
            <FilterButton fields={PEOPLE_FIELDS} clauses={clauses} basePath="/admin/people" query={query} />
          </div>
        }
        banner={<FilterChips clauses={clauses} fields={PEOPLE_FIELDS} basePath="/admin/people" query={query} />}
        empty={
          clauses.length > 0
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
 * Grants lapsing within a week.
 *
 * Outside the component because reading the clock during render is impure —
 * the same rule that caught the Ledger's timestamp helper in Phase 0.
 */
function countExpiringSoon(staff: StaffSummary[], now: number = Date.now()): number {
  const horizon = now + 7 * 86_400_000;
  return staff.filter((s) =>
    s.grants.some((g) => g.expiresAt && g.expiresAt.getTime() < horizon),
  ).length;
}

/** Exported for the access-review screen. */
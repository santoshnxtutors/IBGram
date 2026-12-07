import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminButtonLink } from "../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { PersonChip, StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail } from "../_ui/page-shell";
import { requireCapability } from "../_lib/access";
import { listStaff, type StaffSummary } from "../_lib/staff";
import { LEVEL_RANK } from "../_lib/capabilities";
import { isUnscoped } from "../_lib/scope";

export const dynamic = "force-dynamic";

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
    cell: (s) => (
      <Link href={`/admin/people/${s.staffId}`} className="block">
        <PersonChip
          name={[s.firstName, s.lastName].filter(Boolean).join(" ") || s.username}
          detail={s.jobTitle ?? s.email}
        />
      </Link>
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

export default async function AdminPeoplePage() {
  // 404 rather than 403: someone without people.view must not learn this exists.
  await requireCapability("people.view");

  let staff: StaffSummary[] = [];
  let loadError: string | null = null;
  try {
    staff = await listStaff();
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the staff directory.";
  }

  const byLevel = (level: StaffSummary["level"]) => staff.filter((s) => s.level === level).length;
  const withExtraGrants = staff.filter((s) => s.grants.length > 0).length;
  const expiringSoon = countExpiringSoon(staff);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="People & access"
        description="Everyone who signs in to the console, the level they hold, the extra capabilities granted to them, and where they may act."
        actions={<AdminButtonLink href="/admin/people/add">Add a person</AdminButtonLink>}
      />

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
        getRowState={(s) =>
          s.status !== "active" ? "danger" : s.grants.length > 0 ? "attention" : "idle"
        }
        error={loadError}
        empty={{
          title: "No staff records yet",
          detail:
            "Run scripts/staff/migrate-admin-users.ts --write to bring the existing admin accounts across, then add people here.",
        }}
      />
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
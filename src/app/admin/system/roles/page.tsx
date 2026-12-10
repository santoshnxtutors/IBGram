import type { ReactNode } from "react";
import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminButtonLink, AdminEmptyState, AdminPageHeader, AdminPill } from "../../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { StatusDot } from "../../_ui/marks";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { requireCapability } from "../../_lib/access";
import { roleEditRefusal } from "../../_lib/access-rules";
import {
  ASSIGNABLE_LEVELS,
  CAPABILITIES,
  CAPABILITY_LABELS,
  LEVEL_INFO,
  isFinanceCapability,
  isGrantActive,
  levelCeiling,
  levelLabel,
  type Capability,
} from "../../_lib/capabilities";
import { listRoles, type RoleSummary } from "../../_lib/roles";
import { listStaff, type StaffSummary } from "../../_lib/staff";

export const dynamic = "force-dynamic";
export const metadata = { title: "Roles & levels | IB Gram Admin" };

/**
 * The access model on one screen: the four levels (ceilings), the roles (what
 * people actually get), and the quarterly review of everything outside a role.
 *
 * The review is the part that matters at review time: a temporary extra that
 * nobody revoked is still the most common way access drifts upward.
 */
export default async function RolesPage() {
  const ctx = await requireCapability("access.manage");
  const [list, staff] = await Promise.all([listRoles({ includeArchived: true }), listStaff()]);
  // Finance is an L0's to give, and the person page shows finance grants only
  // to an L0; the review keeps the same secret.
  const review = buildReview(staff, ctx.level === "owner" ? () => true : (c) => !isFinanceCapability(c));
  const editRefusal = roleEditRefusal(ctx);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Roles & levels"
        description="A level is the most someone may ever hold. Their role is what they actually get, plus any named extras, minus any blocks."
        actions={
          !editRefusal && list.ready ? <AdminButtonLink href="/admin/system/roles/new">New role</AdminButtonLink> : undefined
        }
      />

      <MetricRail
        metrics={[
          { label: "People", value: staff.length },
          { label: "Live roles", value: list.roles.filter((role) => !role.archivedAt).length },
          { label: "With extras or blocks", value: review.withGrants.length },
          { label: "Open-ended extras", value: review.openEnded },
          { label: "Lapsing in 30 days", value: review.lapsing.length },
          { label: "Above their level", value: review.aboveLevel.length },
        ]}
      />

      <Section label="Levels">
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {ASSIGNABLE_LEVELS.map((level) => {
            const info = LEVEL_INFO[level];
            const ceiling = levelCeiling(level);
            const outOfReach = CAPABILITIES.filter((capability) => !ceiling.has(capability));
            // The legacy view-only level reads as L3, so it counts there.
            const people = staff.filter((person) => LEVEL_INFO[person.level].code === info.code).length;
            return (
              <li
                key={level}
                className="space-y-1.5 rounded-[var(--ac-radius)] border p-4"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
              >
                <p className="ac-section">
                  {info.code} · {people === 1 ? "1 person" : `${people} people`}
                </p>
                <h3 className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
                  {info.title}
                </h3>
                <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>{info.summary}</p>
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  {outOfReach.length === 0
                    ? "Nothing is out of reach at this level."
                    : `Can never hold: ${outOfReach.map((capability) => CAPABILITY_LABELS[capability]).join(", ")}.`}
                </p>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section label="Roles">
        {list.ready ? (
          <>
            {editRefusal && (
              <p className="mb-2" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                {editRefusal}
              </p>
            )}
            <Ledger
              caption="Roles"
              columns={ROLE_COLUMNS}
              rows={list.roles}
              getRowKey={(role) => role.id}
              getRowHref={(role) => `/admin/system/roles/${role.id}`}
              empty={{ title: "No roles yet", detail: "A Super Admin creates them with New role." }}
            />
          </>
        ) : (
          <AdminEmptyState
            title="Roles arrive with the phase17 migration"
            detail="Run node scripts/migrate-all.mjs --write on this database, then reload this page. Until then everyone keeps the access their level always gave them."
          />
        )}
      </Section>

      <Section label="Access review">
        <p className="mb-3" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          Everything outside a role. Review it once a quarter: each line should have a reason you still agree with.
        </p>
        <div className="grid gap-4 lg:grid-cols-3">
          <ReviewList title="Extra grants and blocks" empty="Nobody holds anything outside their role.">
            {review.withGrants.map(({ person, grants }) => (
              <li key={person.staffId}>
                <PersonLink person={person} />
                <ul className="mt-1 space-y-0.5">
                  {grants.map((grant) => (
                    <li
                      key={`${grant.effect}-${grant.capability}`}
                      style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
                    >
                      <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {grant.effect === "deny" ? "Blocked" : "Extra"}: {labelOf(grant.capability)}
                      </span>
                      {` — ${grant.reason || "no reason recorded"} · `}
                      {grant.expiresAt ? `until ${day(grant.expiresAt)}` : <strong>no expiry</strong>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ReviewList>

          <ReviewList title="Lapsing in the next 30 days" empty="Nothing lapses in the next 30 days.">
            {review.lapsing.map(({ person, grant, until }) => (
              <li key={`${person.staffId}-${grant.effect}-${grant.capability}`}>
                <PersonLink person={person} />
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                  {grant.effect === "deny" ? "Block on" : "Extra"} {labelOf(grant.capability)} ends {day(until)}.
                </p>
              </li>
            ))}
          </ReviewList>

          <ReviewList title="Above their level" empty="Nobody's role or extras reach above their level.">
            {review.aboveLevel.map((person) => (
              <li key={person.staffId}>
                <PersonLink person={person} />
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                  Their role or extras include {person.clipped.map(labelOf).join(", ")}, which {levelLabel(person.level)}{" "}
                  can never hold, so they do not get it. Change their role or their level.
                </p>
              </li>
            ))}
          </ReviewList>
        </div>
      </Section>
    </AdminShell>
  );
}

const ROLE_COLUMNS: Array<LedgerColumn<RoleSummary>> = [
  { key: "name", header: "Role", primary: true, cell: (role) => role.name },
  { key: "description", header: "What it is for", hideOnMobile: true, cell: (role) => role.description ?? "" },
  { key: "permissions", header: "Permissions", align: "right", cell: (role) => role.capabilities.length },
  { key: "people", header: "People", align: "right", cell: (role) => role.memberCount },
  {
    key: "status",
    header: "Status",
    cell: (role) => (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <StatusDot tone={role.archivedAt ? "idle" : "ok"} label={role.archivedAt ? "Archived" : "Live"} />
        {role.containsFinance && <AdminPill>Finance</AdminPill>}
        {role.isSystem && <AdminPill>System</AdminPill>}
      </span>
    ),
  },
];

const day = (value: Date) => value.toISOString().slice(0, 10);
const labelOf = (capability: string) => CAPABILITY_LABELS[capability as Capability] ?? capability;
const nameOf = (person: StaffSummary) => [person.firstName, person.lastName].filter(Boolean).join(" ") || person.username;

/**
 * Everything outside a role, computed outside the component: reading the clock
 * during render is impure, and the 30-day horizon depends on it.
 */
function buildReview(staff: StaffSummary[], shown: (capability: string) => boolean, now: Date = new Date()) {
  const horizon = now.getTime() + 30 * 86_400_000;
  // An L0 holds everything whatever a grant says, so a grant on one is not drift.
  const reviewed = staff.filter((person) => person.level !== "owner");
  const withGrants = reviewed
    .map((person) => ({
      person,
      grants: person.grants.filter((grant) => isGrantActive(grant, now) && shown(grant.capability)),
    }))
    .filter((row) => row.grants.length > 0);
  const grants = withGrants.flatMap(({ person, grants }) => grants.map((grant) => ({ person, grant })));
  return {
    withGrants,
    // A block with no end only ever takes access away; an open-ended extra is the drift.
    openEnded: grants.filter(({ grant }) => grant.effect === "allow" && !grant.expiresAt).length,
    lapsing: grants
      .flatMap(({ person, grant }) =>
        grant.expiresAt && grant.expiresAt.getTime() < horizon ? [{ person, grant, until: grant.expiresAt }] : [],
      )
      .sort((a, b) => a.until.getTime() - b.until.getTime()),
    aboveLevel: reviewed
      .map((person) => ({ ...person, clipped: person.clipped.filter(shown) }))
      .filter((person) => person.clipped.length > 0),
  };
}

function PersonLink({ person }: { person: StaffSummary }) {
  return (
    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
      <Link
        href={`/admin/people/${person.staffId}`}
        className="font-semibold"
        style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-navy-500)" }}
      >
        {nameOf(person)}
      </Link>
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {levelLabel(person.level)}
        {person.roleName ? ` · ${person.roleName}` : ""}
      </span>
    </span>
  );
}

function ReviewList({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <Panel>
      <h3 className="mb-2 font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
        {title}
      </h3>
      {children.length === 0 ? (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{empty}</p>
      ) : (
        <ul className="space-y-3">{children}</ul>
      )}
    </Panel>
  );
}

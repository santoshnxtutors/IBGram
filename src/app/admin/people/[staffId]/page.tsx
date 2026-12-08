import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { MetricRail } from "../../_ui/page-shell";
import { PersonChip, StatusDot, Timestamp } from "../../_ui/marks";
import { getStaffContext, requireCapability, can } from "../../_lib/access";
import { recordActivity } from "../../_lib/audit";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  STAFF_LEVELS,
  levelCapabilities,
  outranks,
  type Capability,
} from "../../_lib/capabilities";
import { SCOPE_KINDS, isUnscoped } from "../../_lib/scope";
import { getStaff, listStaff } from "../../_lib/staff";
import {
  addScopeAction,
  endScopeAction,
  grantCapabilityAction,
  offboardAction,
  revokeCapabilityAction,
  revokeSessionsAction,
  setLevelAction,
} from "../../_lib/staff-actions";
import { AccessControls } from "./AccessControls";
import { ProfileControls } from "./ProfileControls";
import { sendSignInLinkAction, setPausedAction, updateProfileAction } from "./profile-actions";

export const dynamic = "force-dynamic";

const LEVEL_TONE = {
  owner: "danger",
  lead: "warn",
  manager: "info",
  operator: "ok",
  viewer: "idle",
} as const;

/** One person's access, in full: what they hold, where, why, and since when. */
export default async function PersonAccessPage({
  params,
}: {
  params: Promise<{ staffId: string }>;
}) {
  await requireCapability("people.view");
  const { staffId } = await params;
  // "Who opened this record" for the activity log; never blocks the render.
  void recordActivity({ path: `/admin/people/${staffId}`, entityType: "StaffMember", entityId: staffId });

  const person = await getStaff(staffId).catch(() => null);
  if (!person) notFound();

  const actor = await getStaffContext();
  const mayManage = await can("access.manage");
  // You cannot act on a peer or a senior; the server actions enforce it too.
  const mayActOnThisPerson = Boolean(actor && outranks(actor.level, person.level));
  const editable = mayManage && mayActOnThisPerson;
  const [mayEditProfile, everyone] = await Promise.all([can("people.edit"), listStaff({ includeOffboarded: true })]);

  const fromLevel = levelCapabilities(person.level);
  const labelOf = (s: { firstName: string | null; lastName: string | null; username: string }) =>
    [s.firstName, s.lastName].filter(Boolean).join(" ") || s.username;
  const name = labelOf(person);
  const manager = everyone.find((s) => s.staffId === person.reportsToId);
  const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People & access"
        title={name}
        description={person.jobTitle ? `${person.jobTitle} · ${person.email}` : person.email}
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
        metrics={[
          { label: "Level", value: person.level },
          { label: "Capabilities", value: person.capabilities.length },
          { label: "From their level", value: fromLevel.size },
          { label: "Named grants", value: person.grants.length },
          {
            label: "Scope",
            value: isUnscoped(person.scopes) ? "Everywhere" : `${activeCount(person.scopes)} place(s)`,
          },
          { label: "Status", value: person.status },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="order-2 space-y-4 lg:order-1">
          {mayEditProfile && mayActOnThisPerson && (
            <ProfileControls
              staffId={person.staffId}
              personLabel={name}
              jobTitle={person.jobTitle}
              reportsToId={person.reportsToId}
              photoUrl={person.photoUrl}
              managerOptions={everyone
                .filter((s) => s.staffId !== person.staffId && s.status !== "offboarded")
                .map((s) => ({ value: s.staffId, label: `${labelOf(s)}${s.jobTitle ? ` · ${s.jobTitle}` : ""}` }))}
              save={updateProfileAction}
            />
          )}
          {editable ? (
            <AccessControls
              staffId={person.staffId}
              personLabel={name}
              level={person.level}
              status={person.status}
              canOffboard
              levelOptions={STAFF_LEVELS.filter((level) => !actor || outranks(actor.level, level)).map(
                (level) => ({ value: level, label: level }),
              )}
              capabilityOptions={CAPABILITIES.map((capability) => ({
                value: capability,
                label: CAPABILITY_LABELS[capability],
                fromLevel: fromLevel.has(capability),
              }))}
              grants={person.grants.map((grant) => ({
                capability: grant.capability,
                label: CAPABILITY_LABELS[grant.capability as Capability] ?? grant.capability,
                reason: grant.reason,
                expiresAt: day(grant.expiresAt),
                grantedBy: grant.grantedBy,
              }))}
              scopes={person.scopes.map((scope) => ({
                id: scope.id,
                kind: scope.kind,
                refId: scope.refId,
                endedAt: day(scope.endedAt),
              }))}
              scopeKinds={SCOPE_KINDS}
              actions={{
                setLevel: setLevelAction,
                grant: grantCapabilityAction,
                revoke: revokeCapabilityAction,
                addScope: addScopeAction,
                endScope: endScopeAction,
                revokeSessions: revokeSessionsAction,
                offboard: offboardAction,
                setPaused: setPausedAction,
                sendSignInLink: sendSignInLinkAction,
              }}
            />
          ) : (
            <section
              className="rounded-[var(--ac-radius)] border p-4"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
            >
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                {!mayManage
                  ? "You can see this person's access but not change it. That needs the Manage access capability."
                  : "You cannot change the access of someone at or above your own level. Ask an owner."}
              </p>
            </section>
          )}
        </div>

        <aside className="order-1 space-y-4 lg:order-2">
          <Card title="Identity">
            <PersonChip name={name} detail={person.email} photoUrl={person.photoUrl} />
            <Row label="Username" value={person.username} />
            <Row label="Job title" value={person.jobTitle ?? "—"} />
            <Row label="Manager" value={manager ? labelOf(manager) : "—"} />
            <Row label="Level" value={<StatusDot tone={LEVEL_TONE[person.level]} label={person.level} />} />
            <Row
              label="Status"
              value={
                <StatusDot
                  tone={person.status === "active" ? "ok" : person.status === "paused" ? "warn" : "danger"}
                  label={person.status}
                />
              }
            />
            <Row label="Last seen" value={<Timestamp value={person.lastSeenAt} />} />
          </Card>

          <Card title="Teams">
            {person.teams.length === 0 ? (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Not on a team yet.
              </p>
            ) : (
              person.teams.map((team) => <Row key={team.teamId} label={team.name} value={team.role} />)
            )}
          </Card>

          <Card title="Everything they can do">
            <ul className="space-y-1">
              {person.capabilities.map((capability) => (
                <li
                  key={capability}
                  className="flex items-baseline justify-between gap-2"
                  style={{ fontSize: "var(--ac-text-xs)" }}
                >
                  <span style={{ color: "var(--ac-ink-2)" }}>{CAPABILITY_LABELS[capability]}</span>
                  <span className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
                    {fromLevel.has(capability) ? "level" : "granted"}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </aside>
      </div>
    </AdminShell>
  );
}

function activeCount(scopes: Array<{ endedAt: Date | null }>): number {
  return scopes.filter((scope) => !scope.endedAt).length;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section
      className="space-y-2 rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <h2 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3" style={{ fontSize: "var(--ac-text-xs)" }}>
      <span style={{ color: "var(--ac-ink-3)" }}>{label}</span>
      <span className="text-right font-semibold" style={{ color: "var(--ac-ink)" }}>
        {value}
      </span>
    </div>
  );
}

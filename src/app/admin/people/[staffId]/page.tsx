import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { MetricRail } from "../../_ui/page-shell";
import { PersonChip, StatusDot, Timestamp, type DotTone } from "../../_ui/marks";
import { visibleNavGroups } from "../../_ui/nav";
import { requireCapability } from "../../_lib/access";
import { recordActivity } from "../../_lib/audit";
import {
  type AccessActor,
  type StaffNode,
  grantRefusal,
  levelGainRefusal,
  levelLineRefusal,
  levelRefusal,
  manageRefusal,
  managerRefusal,
  reachRefusal,
  roleEditRefusal,
  roleRefusal,
} from "../../_lib/access-rules";
import {
  ASSIGNABLE_LEVELS,
  CAPABILITY_LABELS,
  CAPABILITY_MODULES,
  DATA_REACH,
  DEFAULT_ROLE_FOR_LEVEL,
  FINANCE_CAPABILITIES,
  LEVEL_INFO,
  REACH_LABELS,
  containsFinance,
  isFinanceCapability,
  isGrantActive,
  levelCeiling,
  levelLabel,
  resolveAccess,
  type Capability,
  type CapabilitySource,
  type DataReach,
  type StaffLevelName,
} from "../../_lib/capabilities";
import { listRoles, type RoleList } from "../../_lib/roles";
import { SCOPE_KINDS, isUnscoped } from "../../_lib/scope";
import { getStaff, listStaff, managedTeam, type StaffSummary } from "../../_lib/staff";
import {
  addScopeAction,
  endScopeAction,
  grantCapabilityAction,
  offboardAction,
  revokeCapabilityAction,
  revokeSessionsAction,
  setLevelAction,
  setReachAction,
  setRoleAction,
  updateNameAction,
} from "../../_lib/staff-actions";
import { roleText } from "../hierarchy/tree";
import { AccessControls, type AccessControlsProps, type Choice } from "./AccessControls";
import { prisma } from "@/lib/db";
import { ALERT_EMAIL_OPTIONS, ALERT_EMAIL_PREFIX } from "@/lib/notify/staff-alerts";
import { AlertEmailControls } from "./AlertEmailControls";
import { ProfileControls } from "./ProfileControls";
import { saveAlertEmailsAction, sendSignInLinkAction, setPausedAction, updateProfileAction } from "./profile-actions";

export const dynamic = "force-dynamic";

const LEVEL_TONE: Record<StaffLevelName, DotTone> = {
  owner: "danger",
  lead: "warn",
  manager: "info",
  operator: "ok",
  viewer: "idle",
};

type GrantOption = AccessControlsProps["grantGroups"][number]["options"][number];

/** Where one capability stands for this person. */
type CapState = CapabilitySource | "blocked" | "clipped" | "none";

const STATES: Record<CapState, { label: string; tone: DotTone }> = {
  owner: { label: "Super Admin", tone: "ok" },
  role: { label: "From role", tone: "ok" },
  grant: { label: "Extra grant", tone: "info" },
  blocked: { label: "Blocked", tone: "danger" },
  clipped: { label: "Above their level (not applied)", tone: "warn" },
  none: { label: "Not held", tone: "idle" },
};

/** The metric rail is narrow; the editor uses the long REACH_LABELS. */
const REACH_SHORT: Record<DataReach, string> = { all: "All", team: "Team", own: "Own" };

/** One person's access, in full: what they hold, where it comes from, and who may change it. */
export default async function PersonAccessPage({
  params,
}: {
  params: Promise<{ staffId: string }>;
}) {
  const viewer = await requireCapability("people.view");
  const { staffId } = await params;
  // "Who opened this record" for the activity log; never blocks the render.
  void recordActivity({ path: `/admin/people/${staffId}`, entityType: "StaffMember", entityId: staffId });

  const person = await getStaff(staffId).catch(() => null);
  if (!person) notFound();

  const everyone = await listStaff({ includeOffboarded: true });
  const nodes = everyone.map((s) => ({ staffId: s.staffId, level: s.level, reportsToId: s.reportsToId, status: s.status }));
  const actor: AccessActor = {
    staffId: viewer.staffId,
    level: viewer.level,
    capabilities: viewer.capabilities,
    reach: viewer.reach,
  };
  // The rule every access action enforces (assertMayManage), asked up front so
  // the page offers only what the server will accept.
  const team = viewer.level === "manager" ? await managedTeam(viewer.staffId, nodes) : new Set<string>();
  const refusal = manageRefusal(actor, person, team);
  const isSelf = viewer.staffId === person.staffId;
  const holdsAccessManage = viewer.capabilities.has("access.manage");
  const mayEditAccess = holdsAccessManage && refusal === null;
  const mayEditProfile = viewer.capabilities.has("people.edit") && refusal === null;
  // Anyone may correct their own name; anyone else's follows the hierarchy.
  const mayEditName = viewer.capabilities.has("people.edit") && (isSelf || refusal === null);

  // Finance is shown to whoever may see money, and given only by an L0: anyone
  // else never learns what finance access a colleague holds.
  const seesFinance = viewer.level === "owner" || viewer.capabilities.has("money.view");
  const shown = (capability: string) => seesFinance || !isFinanceCapability(capability);
  const held = person.capabilities.filter(shown);
  const blocks = person.denied.filter(shown);
  const modules = CAPABILITY_MODULES.map((module) => ({
    ...module,
    capabilities: module.capabilities.filter(shown),
  })).filter((module) => module.capabilities.length > 0);
  const menu = visibleNavGroups(new Set<string>(held));

  const name = labelOf(person);
  const manager = everyone.find((s) => s.staffId === person.reportsToId);
  const isOwner = person.level === "owner";
  const roles = mayEditAccess && person.rolesReady && !isOwner ? await listRoles() : null;
  // Counted the way setStaffLevel counts: the OTHER active L0s, plus one for
  // them. Counting only active rows called a paused L0 "the last Super Admin".
  const activeOwners =
    nodes.filter((node) => node.staffId !== person.staffId && node.level === "owner" && node.status === "active").length + 1;
  const editor = mayEditAccess ? accessEditor(person, name, actor, nodes, activeOwners, roles, new Date()) : null;
  const lockedBecause =
    !holdsAccessManage && !isSelf
      ? "You can see this person's access but not change it. That needs the Change access permission."
      : refusal;

  // Their own, or anyone they may edit the profile of (saveAlertEmailsAction holds the same line).
  const mayEditAlerts = isSelf || mayEditProfile;
  let alertEmails: string[] = [];
  try {
    alertEmails = (
      await prisma.notificationPreference.findMany({
        where: { userId: person.userId, eventType: { startsWith: ALERT_EMAIL_PREFIX } },
        select: { eventType: true },
      })
    ).map((row) => row.eventType.slice(ALERT_EMAIL_PREFIX.length));
  } catch (error) {
    // The switches show as off; the rest of the page must still load.
    console.error("[people] could not read alert email switches", error);
  }
  const personCaps = new Set<string>(person.capabilities);
  const alertOptions = ALERT_EMAIL_OPTIONS.map((option) => ({
    key: option.key,
    label: option.label,
    available: isOwner || option.to.every((capability) => personCaps.has(capability)),
  }));

  const roleWords = isOwner ? null : person.roleName ? `${person.roleName} role` : "built-in standard role";
  const roleMetric = isOwner ? "Super Admin" : roleText(person);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People & access"
        title={name}
        description={[[levelLabel(person.level), roleWords].filter(Boolean).join(", "), person.jobTitle, person.email]
          .filter(Boolean)
          .join(" · ")}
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
          { label: "Level", value: LEVEL_INFO[person.level].code },
          { label: "Role", value: roleMetric },
          { label: "Record reach", value: REACH_SHORT[person.dataReach] },
          { label: "Permissions", value: held.length },
          { label: "Blocks", value: blocks.length },
          {
            label: "Territory",
            value: isUnscoped(person.scopes) ? "Everywhere" : `${activeCount(person.scopes)} place(s)`,
          },
          { label: "Status", value: person.status.charAt(0).toUpperCase() + person.status.slice(1) },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="order-2 space-y-4 lg:order-1">
          {mayEditName && (
            <ProfileControls
              staffId={person.staffId}
              personLabel={name}
              isSelf={isSelf}
              firstName={person.firstName}
              lastName={person.lastName}
              jobTitle={person.jobTitle}
              reportsToId={person.reportsToId}
              photoUrl={person.photoUrl}
              managerOptions={
                mayEditProfile
                  ? everyone
                      // Only managers updateProfileAction accepts (senior, no loop). The
                      // current one stays listed so the select shows the truth.
                      .filter((s) => s.staffId === person.reportsToId || managerRefusal(nodes, person.staffId, s.staffId) === null)
                      .map((s) => ({ value: s.staffId, label: `${labelOf(s)}${s.jobTitle ? ` · ${s.jobTitle}` : ""}` }))
                  : []
              }
              saveName={updateNameAction}
              saveProfile={mayEditProfile ? updateProfileAction : undefined}
            />
          )}

          {!person.rolesReady && (
            <Notice>
              Roles, record reach and blocks arrive with the phase17 migration. Until it runs, everyone has their
              level&apos;s default access plus any extra permissions.
            </Notice>
          )}

          {editor ? (
            <AccessControls
              {...editor}
              actions={{
                setLevel: setLevelAction,
                setRole: setRoleAction,
                setReach: setReachAction,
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
            <Notice>{lockedBecause}</Notice>
          )}

          <AlertEmailControls
            staffId={person.staffId}
            email={person.email}
            isSelf={isSelf}
            options={alertOptions}
            selected={alertEmails}
            editable={mayEditAlerts}
            save={saveAlertEmailsAction}
          />

          <Card title="What they can do">
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              Their role, plus extra grants, minus blocks, never above what their level allows.
            </p>
            <table className="w-full" style={{ fontSize: "var(--ac-text-sm)" }}>
              <thead>
                <tr style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
                  <th scope="col" className="py-1 text-left font-semibold">
                    Permission
                  </th>
                  <th scope="col" className="py-1 text-right font-semibold">
                    Where it stands
                  </th>
                </tr>
              </thead>
              {modules.map((module) => (
                <tbody key={module.id}>
                  <tr>
                    <th colSpan={2} scope="rowgroup" className="ac-section pt-3 pb-1 text-left">
                      {module.label}
                    </th>
                  </tr>
                  {module.capabilities.map((capability) => {
                    const state = STATES[stateOf(person, capability)];
                    return (
                      <tr key={capability} className="border-t" style={{ borderColor: "var(--ac-line)" }}>
                        <td className="py-1.5 pr-3" style={{ color: "var(--ac-ink)" }}>
                          {CAPABILITY_LABELS[capability]}
                        </td>
                        <td className="py-1.5 text-right" style={{ fontSize: "var(--ac-text-xs)" }}>
                          <StatusDot tone={state.tone} label={state.label} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </Card>

          <Card title="Menu they see">
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              The console menu with their permissions. Every page still checks access itself.
            </p>
            <dl className="space-y-2">
              {menu.map((group) => (
                <div key={group.id}>
                  <dt className="font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
                    {group.label}
                  </dt>
                  <dd style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                    {group.items.map((item) => item.label).join(", ")}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        </div>

        <aside className="order-1 space-y-4 lg:order-2">
          <Card title="Identity">
            <PersonChip name={name} detail={person.email} photoUrl={person.photoUrl} />
            <Row label="Username" value={person.username} />
            <Row label="Job title" value={person.jobTitle ?? "None"} />
            <Row label="Manager" value={manager ? labelOf(manager) : "None"} />
            <Row label="Level" value={<StatusDot tone={LEVEL_TONE[person.level]} label={levelLabel(person.level)} />} />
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
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Not on a team yet.</p>
            ) : (
              person.teams.map((team) => <Row key={team.teamId} label={team.name} value={team.role} />)
            )}
          </Card>
        </aside>
      </div>
    </AdminShell>
  );
}

/**
 * Everything the access editor may offer, each option asked of the same rules
 * the actions enforce. Finance options never leave the server for anyone but
 * an L0.
 */
function accessEditor(
  person: StaffSummary,
  name: string,
  actor: AccessActor,
  nodes: readonly StaffNode[],
  activeOwners: number,
  roles: RoleList | null,
  now: Date,
): Omit<AccessControlsProps, "actions"> {
  const viewerIsOwner = actor.level === "owner";
  const targetIsOwner = person.level === "owner";
  const held = new Set<string>(person.capabilities);
  const ceiling = levelCeiling(person.level);
  const named = new Map(person.grants.filter((grant) => isGrantActive(grant, now)).map((g) => [g.capability, g]));

  // Every rule setStaffLevel applies, so a level is offered only if the server takes it.
  // The summary has no role capabilities; what they hold plus what their level
  // clips is the same set (role and extras, minus blocks), so it stands in.
  const roleNow = person.roleId ? { capabilities: [...person.capabilities, ...person.clipped] } : undefined;
  const levelWhy = (level: StaffLevelName) =>
    levelRefusal(actor, person.level, level, activeOwners) ??
    levelLineRefusal(nodes, person.staffId, level) ??
    levelGainRefusal(actor, new Set(person.capabilities), resolveAccess(level, person.grants, now, roleNow).capabilities);

  // `viewer` is the legacy level: never offered, but still listed while they hold it.
  const levels: readonly StaffLevelName[] = (ASSIGNABLE_LEVELS as readonly StaffLevelName[]).includes(person.level)
    ? ASSIGNABLE_LEVELS
    : [person.level, ...ASSIGNABLE_LEVELS];

  let role: AccessControlsProps["role"] = null;
  if (roles?.ready && !targetIsOwner) {
    // The level's standard role is a live row like any other: giving it is how
    // someone goes back to standard, and they then follow every edit to it.
    const standardId = person.level === "owner" ? null : DEFAULT_ROLE_FOR_LEVEL[person.level];
    const options: NonNullable<AccessControlsProps["role"]>["options"] = [];
    const hidden: NonNullable<AccessControlsProps["role"]>["hidden"] = [];
    for (const r of roles.roles) {
      const refusal = roleRefusal(actor, r);
      const label = r.id === standardId ? `${r.name} (standard for ${LEVEL_INFO[person.level].code})` : r.name;
      if (!refusal || r.id === person.roleId) {
        options.push({ value: r.id, label, description: r.description, disabled: refusal !== null });
      } else if (actor.level === "owner" || actor.capabilities.has("money.view") || !containsFinance(r.capabilities)) {
        // Withheld, with the rule's sentence. Someone who may not see money is not told which roles carry it.
        hidden.push({ label, reason: refusal });
      }
    }
    // An archived role is not in the live list, but it is still theirs until changed.
    if (person.roleId && !options.some((option) => option.value === person.roleId)) {
      options.push({ value: person.roleId, label: `${person.roleName ?? "Their role"} (archived)`, description: null, disabled: true });
    }
    // No role at all is the copy built into the code, listed only as their
    // current value: edits to the role rows do not reach it.
    if (!person.roleId) {
      options.unshift({
        value: "",
        label: roleText(person),
        description: "Their level's built-in standard access, plus extra permissions, minus blocks. Editing a role does not change it.",
        disabled: false,
      });
    }
    role = { current: person.roleId ?? "", canEditRoles: roleEditRefusal(actor) === null, options, hidden };
  }

  return {
    staffId: person.staffId,
    personLabel: name,
    status: person.status,
    level: {
      current: person.level,
      options: choices(levels, person.level, levelWhy, levelLabel),
      // Why the list is short, e.g. "You can only set a level below your own (L2)". Lowest
      // level first, so the reason given is about the next step rather than L0.
      note: [...ASSIGNABLE_LEVELS].reverse().filter((level) => level !== person.level).map(levelWhy).find(Boolean) ?? null,
    },
    role,
    reach:
      person.rolesReady && !targetIsOwner
        ? {
            current: person.dataReach,
            options: choices(DATA_REACH, person.dataReach, (reach) => reachRefusal(actor, reach), (reach) => REACH_LABELS[reach]),
            note: DATA_REACH.map((reach) => reachRefusal(actor, reach)).find(Boolean) ?? null,
          }
        : null,
    grants: targetIsOwner
      ? null
      : person.grants
          .filter((grant) => viewerIsOwner || !isFinanceCapability(grant.capability))
          .map((grant) => ({
            capability: grant.capability,
            label: CAPABILITY_LABELS[grant.capability as Capability] ?? grant.capability,
            effect: grant.effect,
            reason: grant.reason,
            expiresAt: day(grant.expiresAt),
            expired: !isGrantActive(grant, now),
            grantedBy: grant.grantedBy,
            // Lifting a block gives access back, so it follows the rule for giving.
            removeRefusal: grant.effect === "deny" ? grantRefusal(actor, grant.capability, "allow") : null,
          })),
    grantGroups: targetIsOwner
      ? []
      : CAPABILITY_MODULES.map((module) => ({
          label: module.label,
          options: module.capabilities.flatMap<GrantOption>((capability) => {
            // Only an L0 gives finance, so nobody else is even offered it.
            if (isFinanceCapability(capability) && !viewerIsOwner) return [];
            // Already given or blocked by name: changed from the list instead.
            if (named.has(capability)) return [];
            const label = CAPABILITY_LABELS[capability];
            if (held.has(capability)) return person.rolesReady ? [{ value: capability, label, effect: "deny" }] : [];
            // Above their level a grant would be clipped and do nothing.
            if (!ceiling.has(capability) || grantRefusal(actor, capability, "allow") !== null) return [];
            return [{ value: capability, label, effect: "allow" }];
          }),
        })).filter((group) => group.options.length > 0),
    canBlock: person.rolesReady && !targetIsOwner,
    finance:
      viewerIsOwner && !targetIsOwner
        ? [...FINANCE_CAPABILITIES].map((capability) => {
            const state = stateOf(person, capability);
            // Their level can never hold it, so there is no Give button: say why.
            const aboveLevel = !ceiling.has(capability) && (state === "none" || state === "blocked");
            return {
              capability,
              label: CAPABILITY_LABELS[capability],
              state: aboveLevel ? `${LEVEL_INFO[person.level].code} can never hold this. Raise their level first.` : STATES[state].label,
              action: financeAction(state, named.get(capability)?.effect === "allow", person.rolesReady, ceiling.has(capability)),
            };
          })
        : null,
    scopes: person.scopes.map((scope) => ({
      id: scope.id,
      kind: scope.kind,
      refId: scope.refId,
      endedAt: day(scope.endedAt),
    })),
    scopeKinds: SCOPE_KINDS,
  };
}

/** What the viewer may set, plus the current value (disabled if they could not set it), so a select shows the truth. */
function choices<T extends string>(
  values: readonly T[],
  current: string,
  refusal: (value: T) => string | null,
  label: (value: T) => string,
): Choice[] {
  return values.flatMap((value) => {
    const disabled = refusal(value) !== null;
    return disabled && value !== current ? [] : [{ value, label: label(value), disabled }];
  });
}

/**
 * Give and Remove on the finance section. Remove takes back a grant made by
 * name; anything else they hold (their role, or See money implying rates) is
 * removed with a block, because a role is shared and is not edited from one
 * person's page.
 */
function financeAction(
  state: CapState,
  givenByName: boolean,
  rolesReady: boolean,
  fitsLevel: boolean,
): "give" | "revoke" | "block" | null {
  if (state === "owner") return null;
  if (state === "grant" && givenByName) return "revoke";
  if (state === "role" || state === "grant") return rolesReady ? "block" : null;
  if (state === "clipped") return givenByName ? "revoke" : null;
  // Not held, or blocked: giving by name replaces any block.
  return fitsLevel ? "give" : null;
}

function stateOf(person: StaffSummary, capability: Capability): CapState {
  if (person.denied.includes(capability)) return "blocked";
  const source = person.sources[capability];
  if (source) return source;
  return person.clipped.includes(capability) ? "clipped" : "none";
}

function labelOf(s: { firstName: string | null; lastName: string | null; username: string }): string {
  return [s.firstName, s.lastName].filter(Boolean).join(" ") || s.username;
}

function day(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function activeCount(scopes: Array<{ endedAt: Date | null }>): number {
  return scopes.filter((scope) => !scope.endedAt).length;
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="rounded-[var(--ac-radius)] border p-4"
      style={{
        borderColor: "var(--ac-line)",
        background: "var(--ac-surface)",
        fontSize: "var(--ac-text-sm)",
        color: "var(--ac-ink-2)",
      }}
    >
      {children}
    </p>
  );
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

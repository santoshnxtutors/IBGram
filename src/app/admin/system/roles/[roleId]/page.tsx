import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader, AdminPill } from "../../../_components/AdminPrimitives";
import { Panel } from "../../../_ui/page-shell";
import { requireCapability } from "../../../_lib/access";
import { roleEditRefusal } from "../../../_lib/access-rules";
import { CAPABILITY_LABELS, CAPABILITY_MODULES, levelLabel } from "../../../_lib/capabilities";
import { listRoles, roleMembers } from "../../../_lib/roles";
import { archiveRoleAction, restoreRoleAction, updateRoleAction } from "../../../_lib/staff-actions";
import { RoleEditor } from "../RoleEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Role | IB Gram Admin" };

/**
 * One role: what it gives and who holds it. A Super Admin (L0) edits it here;
 * everyone else with access.manage reads it, so they can see exactly what they
 * would be handing someone before they give it.
 */
export default async function RolePage({ params }: { params: Promise<{ roleId: string }> }) {
  const ctx = await requireCapability("access.manage");
  const { roleId } = await params;

  const list = await listRoles({ includeArchived: true });
  if (!list.ready) {
    return (
      <AdminShell>
        <AdminEmptyState
          title="Roles arrive with the phase17 migration"
          detail="Run node scripts/migrate-all.mjs --write on this database, then reload this page."
        />
      </AdminShell>
    );
  }
  const role = list.roles.find((candidate) => candidate.id === roleId);
  if (!role) notFound();

  const members = await roleMembers(role.id);
  const editRefusal = roleEditRefusal(ctx);
  const held = new Set<string>(role.capabilities);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Roles & levels"
        title={role.name}
        description={role.description ?? undefined}
        actions={
          <>
            {!editRefusal && (
              <Link href={`/admin/system/roles/new?from=${role.id}`} className={linkButton} style={linkStyle}>
                Copy to a new role
              </Link>
            )}
            <Link href="/admin/system/roles" className={linkButton} style={linkStyle}>
              All roles
            </Link>
          </>
        }
      />

      <p
        className="mb-4 flex flex-wrap items-center gap-2"
        style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
      >
        {role.capabilities.length === 1 ? "1 permission" : `${role.capabilities.length} permissions`} ·{" "}
        {role.memberCount === 1 ? "1 person holds it" : `${role.memberCount} people hold it`}
        {role.containsFinance && <AdminPill>Finance</AdminPill>}
        {role.isSystem && <AdminPill>System</AdminPill>}
        {role.archivedAt && <AdminPill>Archived</AdminPill>}
      </p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          {editRefusal ? (
            <Panel>
              <p className="mb-3" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                {editRefusal}
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {CAPABILITY_MODULES.map((group) => {
                  const inGroup = group.capabilities.filter((capability) => held.has(capability));
                  if (inGroup.length === 0) return null;
                  return (
                    <div key={group.id}>
                      <h2 className="ac-section">{group.label}</h2>
                      <ul className="mt-1 space-y-0.5" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                        {inGroup.map((capability) => (
                          <li key={capability}>{CAPABILITY_LABELS[capability]}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </Panel>
          ) : (
            <RoleEditor
              // A different role is a fresh form, not the last one's ticks.
              key={role.id}
              name={role.name}
              description={role.description ?? ""}
              capabilities={role.capabilities}
              save={updateRoleAction}
              role={{
                id: role.id,
                memberCount: role.memberCount,
                archived: Boolean(role.archivedAt),
                archive: archiveRoleAction,
                restore: restoreRoleAction,
              }}
            />
          )}
        </div>

        <aside>
          <Panel>
            <h2 className="ac-section mb-2">People holding it</h2>
            {members.length === 0 ? (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Nobody holds this role.</p>
            ) : (
              <ul className="space-y-1.5">
                {members.map((member) => (
                  <li
                    key={member.staffId}
                    className="flex items-baseline justify-between gap-2"
                    style={{ fontSize: "var(--ac-text-xs)" }}
                  >
                    <Link
                      href={`/admin/people/${member.staffId}`}
                      className="font-semibold"
                      style={{ color: "var(--ac-navy-500)" }}
                    >
                      {member.name}
                    </Link>
                    <span className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
                      {levelLabel(member.level)}
                      {member.status === "paused" ? " · paused" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </aside>
      </div>
    </AdminShell>
  );
}

const linkButton = "rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold";
const linkStyle = { borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" } as const;

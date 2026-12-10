import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { roleEditRefusal } from "../../../_lib/access-rules";
import { listRoles } from "../../../_lib/roles";
import { createRoleAction } from "../../../_lib/staff-actions";
import { RoleEditor } from "../RoleEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "New role | IB Gram Admin" };

/** A new role, blank or (with ?from=<roleId>) starting from another role's permissions. */
export default async function NewRolePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const ctx = await requireCapability("access.manage");
  // Only a Super Admin makes roles. To anyone else this page does not exist,
  // the same answer the gate gives a missing capability.
  if (roleEditRefusal(ctx)) notFound();

  const { from } = await searchParams;
  const list = await listRoles({ includeArchived: true });
  const source = list.roles.find((role) => role.id === from);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Roles & levels"
        title="New role"
        description="Tick what someone holding it may do. Their level still caps it, and only you can give finance."
        actions={
          <Link
            href="/admin/system/roles"
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
          >
            All roles
          </Link>
        }
      />

      {list.ready ? (
        <>
          {source && (
            <p className="mb-3" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
              Starting from the permissions of {source.name}.
            </p>
          )}
          <RoleEditor key={source?.id ?? "blank"} capabilities={source?.capabilities ?? []} save={createRoleAction} />
        </>
      ) : (
        <AdminEmptyState
          title="Roles arrive with the phase17 migration"
          detail="Run node scripts/migrate-all.mjs --write on this database, then reload this page."
        />
      )}
    </AdminShell>
  );
}

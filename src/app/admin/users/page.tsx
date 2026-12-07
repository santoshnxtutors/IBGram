import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { AdminUsersManager } from "../_components/AdminUsersManager";
import { getAdminUsers } from "../_lib/admin-users";
import { requireCapability } from "../_lib/access";

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * The admin membership list IS the access model. Reading who holds what is the first step in attacking it.
 */
export default async function UsersPage() {
  await requireCapability("access.manage");

  const users = getAdminUsers();
  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Users"
        title="Admin Users"
        description="Add admin users, assign roles, control permissions and disable access without exposing secrets to the browser."
      />
      <AdminUsersManager initialUsers={users} />
    </AdminShell>
  );
}



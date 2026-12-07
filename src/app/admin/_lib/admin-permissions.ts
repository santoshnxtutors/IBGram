import type { AdminPermission, AdminUserRole } from "../_types/admin";

/**
 * The legacy permission list and the role defaults built from it.
 *
 * Split out of `admin-users.ts` so a plain Node script can read them.
 * `admin-users.ts` is `server-only` for a real reason — it reads and writes the
 * JSON credential store on disk — but these two values are plain constants, and
 * the Phase 1A cutover script needs them to translate each old role into the
 * new capability set. Importing them from `admin-users.ts` made the script
 * throw on load:
 *
 *   Error: This module cannot be imported from a Client Component module.
 *
 * Kept as the single definition rather than copied into the script, so the
 * cutover cannot drift from what the console actually grants.
 */

export const ALL_ADMIN_PERMISSIONS: AdminPermission[] = [
  "dashboard:read",
  "pages:read",
  "pages:write",
  "pages:publish",
  "generator:use",
  "tutors:write",
  "locations:write",
  "seo:write",
  "assets:write",
  "imports:write",
  "settings:write",
  "users:manage",
];

export const ROLE_PERMISSIONS: Record<AdminUserRole, AdminPermission[]> = {
  owner: ALL_ADMIN_PERMISSIONS,
  admin: ALL_ADMIN_PERMISSIONS.filter((permission) => permission !== "settings:write"),
  editor: [
    "dashboard:read",
    "pages:read",
    "pages:write",
    "generator:use",
    "tutors:write",
    "locations:write",
    "seo:write",
    "assets:write",
  ],
  viewer: ["dashboard:read", "pages:read"],
};

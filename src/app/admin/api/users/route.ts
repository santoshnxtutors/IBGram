import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { createAdminUser, deleteAdminUser, getAdminUsers, isDatabaseUser, updateAdminUser, canManageUsers } from "../../_lib/admin-users";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { adminUserCreateSchema, adminUserUpdateSchema } from "../../_validators/admin-validators";

export const dynamic = "force-dynamic";

/**
 * Every method here is `access.manage`, which is reason-gated: the reason comes
 * from the body on POST/PATCH and from `?reason=` on the methods that have no
 * body. Without one the gate answers 422 before anything is read or written.
 *
 * The staff store these functions write is a file, not a table, so the audit row
 * lands in its own transaction around the write rather than inside it.
 */

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  // A read, so no step-up reason: see `reading` in requireCapabilityForApi.
  const ctx = await requireCapabilityForApi("access.manage", { reading: true });
  if (isResponse(ctx)) return ctx;

  return jsonNoStore({ users: getAdminUsers() });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  if (!canManageUsers(session)) return jsonNoStore({ error: "You do not have permission to manage users." }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  const ctx = await requireCapabilityForApi("access.manage", { reason });
  if (isResponse(ctx)) return ctx;

  const parsed = adminUserCreateSchema.safeParse(body);
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid user." }, { status: 400 });
  // Checked here, outside mutateAs's transaction: a JSON user named like a
  // database account would sign in with that account's access.
  if (await isDatabaseUser(parsed.data.username, parsed.data.email)) {
    return jsonNoStore({ error: "A user with this username or email already exists." }, { status: 400 });
  }

  try {
    const user = await mutateAs(ctx, {
      action: "staffUser.create",
      entityType: "AdminUser",
      reason,
      metadata: { username: parsed.data.username },
      run: async () => createAdminUser(parsed.data),
    });
    return jsonNoStore({ user }, { status: 201 });
  } catch (error) {
    return jsonNoStore({ error: error instanceof Error ? error.message : "Could not create user." }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  if (!canManageUsers(session)) return jsonNoStore({ error: "You do not have permission to manage users." }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  const ctx = await requireCapabilityForApi("access.manage", { reason });
  if (isResponse(ctx)) return ctx;

  const parsed = adminUserUpdateSchema.safeParse(body);
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid user update." }, { status: 400 });

  try {
    const user = await mutateAs(ctx, {
      action: "staffUser.update",
      entityType: "AdminUser",
      entityId: parsed.data.id,
      reason,
      run: async () => updateAdminUser(parsed.data),
    });
    return jsonNoStore({ user });
  } catch (error) {
    return jsonNoStore({ error: error instanceof Error ? error.message : "Could not update user." }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  if (!canManageUsers(session)) return jsonNoStore({ error: "You do not have permission to manage users." }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const reason = searchParams.get("reason") ?? undefined;

  const ctx = await requireCapabilityForApi("access.manage", { reason });
  if (isResponse(ctx)) return ctx;

  const id = searchParams.get("id");
  if (!id) return jsonNoStore({ error: "User id is required." }, { status: 400 });

  try {
    await mutateAs(ctx, {
      action: "staffUser.delete",
      entityType: "AdminUser",
      entityId: id,
      reason,
      run: async () => deleteAdminUser(id),
    });
    return jsonNoStore({ ok: true });
  } catch (error) {
    return jsonNoStore({ error: error instanceof Error ? error.message : "Could not delete user." }, { status: 400 });
  }
}

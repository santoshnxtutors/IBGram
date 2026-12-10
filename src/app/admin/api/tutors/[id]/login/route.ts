import type { NextRequest } from "next/server";
import { z } from "zod";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { requireAdminRequest } from "../../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../../_lib/access";
import { forceSignOut } from "../../../../_lib/account-control";
import { mutateAs } from "../../../../_lib/audit";
import { refuseOutOfScope } from "../../../../_lib/record-scope";

export const dynamic = "force-dynamic";

/**
 * The login a tutor signs in with.
 *
 * A `Tutor` row is a public profile. A `User` row is an account. Nothing in the
 * tutor editor created the second one, so a tutor added by an operator could be
 * published, booked and paid — and still could not open the tutor dashboard,
 * which is the entire teacher module. Creating the profile without the login
 * was a half-created person, and the half that was missing was the half the
 * tutor themselves uses.
 *
 * POST creates the account and links `Tutor.userId`. PATCH sets a new password
 * for a tutor who already has one, because the stored hash cannot be read back
 * — "resend their password" is not a thing that can be done honestly, so the
 * reset IS the resend, and it says so in the UI.
 *
 * Deliberately does NOT touch `status` or `approved`.
 * `/admin/api/tutor-applications/[id]/login` sets both — so creating a login
 * there publishes the tutor to the public site as a side effect, which for a
 * tutor with no hourly rate puts a profile nobody can book in front of
 * parents. Publishing is its own decision, with its own button.
 */

const createSchema = z.object({
  email: z.string({ message: "An email address is required." }).trim().toLowerCase().email("Enter a valid email address.").max(240),
  phone: z.string().trim().max(40, "Phone number is too long.").optional().default(""),
  password: z.string({ message: "A password is required." }).min(10, "Password must be at least 10 characters.").max(200),
  reason: z.string().trim().min(8, "Give a reason of at least 8 characters.").max(500),
});

const resetSchema = z.object({
  password: z.string({ message: "A password is required." }).min(10, "Password must be at least 10 characters.").max(200),
  reason: z.string().trim().min(8, "Give a reason of at least 8 characters.").max(500),
});

/**
 * email -> a free username.
 *
 * The same loop as `/admin/api/accounts`, `/admin/api/tutor-applications/[id]/login`
 * and `src/lib/students.ts`, which is three copies too many — it belongs in
 * `src/lib/users.ts` next to `ensureStudentAccount`, and moving it there means
 * editing files this change does not own.
 */
async function uniqueUsername(seed: string): Promise<string> {
  const base = seed.split("@")[0].toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "tutor";
  let username = base;
  let attempt = 1;
  while (await prisma.user.findUnique({ where: { username }, select: { id: true } })) {
    attempt += 1;
    username = `${base}${attempt}`;
  }
  return username;
}

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  return (await request.json().catch(() => ({}))) as Record<string, unknown>;
}

/** Create the login for an existing tutor and link it. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  // Read before the gate: `access.manage` is reason-gated and the reason
  // travels in the body.
  const body = await readBody(request);
  const ctx = await requireCapabilityForApi("access.manage", {
    reason: typeof body.reason === "string" ? body.reason : undefined,
  });
  if (isResponse(ctx)) return ctx;

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid login details." }, { status: 400 });
  const input = parsed.data;

  const policy = validatePasswordPolicy(input.password);
  if (!policy.valid) return jsonNoStore({ error: policy.errors.join(" ") }, { status: 400 });

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const tutor = await prisma.tutor.findFirst({
    where: { OR: [{ id }, { slug: id }] },
    select: { id: true, userId: true, displayName: true },
  });
  if (!tutor) return jsonNoStore({ error: `No tutor found for "${id}".` }, { status: 404 });
  if (tutor.userId) {
    return jsonNoStore(
      { error: "This tutor already has a login. Reset the password instead of creating a second account." },
      { status: 409 },
    );
  }

  const clash = await prisma.user.findFirst({ where: { email: input.email }, select: { id: true } });
  if (clash) {
    return jsonNoStore(
      { error: "Another account already uses that email address. Use a different one, or link the existing account." },
      { status: 409 },
    );
  }

  // Both of these are resolved before the transaction: the username loop polls
  // the database and scrypt is deliberately slow, and neither belongs inside
  // an open transaction.
  const username = await uniqueUsername(input.email);
  const passwordHash = await hashPassword(input.password);
  const [firstName, ...rest] = tutor.displayName.trim().split(/\s+/);

  const created = await mutateAs(ctx, {
    action: "tutor.login.create",
    entityType: "User",
    reason: input.reason,
    metadata: { tutorId: tutor.id, email: input.email },
    run: async (tx) => {
      const user = await tx.user.create({
        data: {
          email: input.email,
          username,
          passwordHash,
          firstName: firstName || tutor.displayName,
          lastName: rest.join(" ") || null,
          accountType: "tutor",
          status: "active",
        },
        select: { id: true, username: true },
      });

      await tx.tutor.update({
        where: { id: tutor.id },
        data: {
          userId: user.id,
          email: input.email,
          ...(input.phone ? { phone: input.phone } : {}),
        },
      });

      return user;
    },
  });

  // `user.credentials` is transactional — somebody who never receives the
  // password we just set for them cannot sign in at all — so the ceilings and
  // the kill switch do not hold it back, but the suppression list does.
  const { ok: emailed } = await sendTemplatedEmail({
    eventType: "user.credentials",
    templateKey: "tutor.credentials",
    to: input.email,
    variables: { name: tutor.displayName, email: input.email, password: input.password },
  });

  return jsonNoStore(
    { ok: true, userId: created.id, username: created.username, email: input.email, emailed },
    { status: 201 },
  );
}

/** Set a new password for a tutor who already has a login, and send it. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const body = await readBody(request);
  const ctx = await requireCapabilityForApi("access.manage", {
    reason: typeof body.reason === "string" ? body.reason : undefined,
  });
  if (isResponse(ctx)) return ctx;

  const parsed = resetSchema.safeParse(body);
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid password." }, { status: 400 });
  const input = parsed.data;

  const policy = validatePasswordPolicy(input.password);
  if (!policy.valid) return jsonNoStore({ error: policy.errors.join(" ") }, { status: 400 });

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const tutor = await prisma.tutor.findFirst({
    where: { OR: [{ id }, { slug: id }] },
    select: {
      id: true,
      userId: true,
      displayName: true,
      owner: { select: { email: true, staffMember: { select: { status: true } }, roles: { select: { role: { select: { name: true } } } } } },
    },
  });
  if (!tutor) return jsonNoStore({ error: `No tutor found for "${id}".` }, { status: 404 });
  if (!tutor.userId || !tutor.owner) {
    return jsonNoStore({ error: "This tutor has no login yet. Create one first." }, { status: 409 });
  }
  // The same password opens the console, and this route skips the hierarchy
  // rules (manageRefusal) that People & access applies to staff.
  // The env owner has no StaffMember row but signs in with this same hash, so
  // any non-"viewer" role counts too (account-control's isStaffLogin). A leaver
  // who still teaches is the one staff login this route may reset.
  const staff = tutor.owner.staffMember;
  const consoleLogin = staff
    ? staff.status !== "offboarded"
    : tutor.owner.roles.some((entry) => entry.role.name !== "viewer");
  if (consoleLogin) {
    return jsonNoStore({ error: "This login belongs to a staff member. Change it from their People page." }, { status: 409 });
  }

  const email = tutor.owner.email;
  const passwordHash = await hashPassword(input.password);
  const userId = tutor.userId;

  await mutateAs(ctx, {
    action: "tutor.login.reset",
    entityType: "User",
    entityId: userId,
    reason: input.reason,
    metadata: { tutorId: tutor.id },
    run: async (tx) => tx.user.update({ where: { id: userId }, data: { passwordHash }, select: { id: true } }),
  });

  // A password change that leaves the old sessions alive has not changed who
  // can get in. `forceSignOut` is the existing, audited revoke.
  let signedOut: number | null = null;
  try {
    signedOut = (await forceSignOut({ userId, reason: input.reason })).sessions;
  } catch {
    // The reset itself is committed; a revoke that fails must not read as a
    // failed reset. The count comes back null and the UI says so.
    signedOut = null;
  }

  const { ok: emailed } = await sendTemplatedEmail({
    eventType: "user.credentials",
    templateKey: "tutor.credentials",
    to: email,
    variables: { name: tutor.displayName, email, password: input.password },
  });

  return jsonNoStore({ ok: true, userId, email, emailed, signedOut });
}

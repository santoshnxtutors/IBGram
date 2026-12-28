"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, isMissingTableError, requireCapability } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { prisma } from "@/lib/db";

/**
 * Clearing your own inbox.
 *
 * Both writes scope on `staffId` **inside the WHERE clause**, via `updateMany`
 * rather than a read followed by an `update`. That is deliberate: with the id
 * alone, any signed-in staff member could mark somebody else's escalation read
 * and make a breach disappear from the one place it was going to be seen.
 * Matching zero rows is the refusal, and it needs no second check to be right.
 *
 * Neither throws — a thrown server action reaches the browser as an opaque
 * digest, so the person who just clicked would not know whether it landed.
 */

export type NotificationActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/inbox";

/**
 * The lowest capability every level holds, because everybody gets notified.
 *
 * It gates reaching the surface, not whose inbox is read; the scoping above is
 * what does that. A viewer with nothing but `convos.view` still has work
 * handed to them and still needs to see it.
 */
const INBOX_CAPABILITY = "convos.view" as const;

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) return "You do not have access to do that.";
  if (isMissingTableError(caught)) {
    return "Notifications are not available on this environment yet — the Phase 4 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** Mark one notice read. */
export async function markNotificationReadAction(form: FormData): Promise<NotificationActionResult> {
  try {
    const ctx = await requireCapability(INBOX_CAPABILITY);
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which notification?" };

    const now = new Date();

    /**
     * Checked before the audited write, not after.
     *
     * `updateMany` guarded on `staffId: ctx.staffId` already stops somebody
     * marking another person's notice read — but running `mutateAs`
     * unconditionally wrote an audit row saying they did, matching zero rows.
     * An attempt against somebody else's inbox then reads in the audit trail
     * exactly like a successful one, which is the opposite of what the trail
     * is for.
     */
    const mine = await prisma.notification.findFirst({
      where: { id, staffId: ctx.staffId, readAt: null },
      select: { id: true },
    });
    if (!mine) return { ok: true, message: "Already read." };

    const updated = await mutateAs(ctx, {
      action: "notification.read",
      entityType: "Notification",
      entityId: id,
      metadata: { staffId: ctx.staffId },
      run: (tx) =>
        tx.notification.updateMany({
          where: { id, staffId: ctx.staffId, readAt: null },
          data: { readAt: now },
        }),
    });

    if (updated.count === 0) return { ok: true, message: "Already read." };

    revalidatePath(PATH);
    return { ok: true, message: "Marked as read." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Delete all read notifications for the signed-in staff member. */
export async function clearReadNotificationsAction(): Promise<NotificationActionResult> {
  try {
    const ctx = await requireCapability(INBOX_CAPABILITY);

    const deleted = await mutateAs(ctx, {
      action: "notification.clear_read",
      entityType: "Notification",
      metadata: { staffId: ctx.staffId },
      run: (tx) =>
        tx.notification.deleteMany({
          where: { staffId: ctx.staffId, readAt: { not: null } },
        }),
    });

    if (deleted.count === 0) return { ok: true, message: "Nothing to clear." };

    revalidatePath(PATH);
    return { ok: true, message: `Cleared ${deleted.count} read notification${deleted.count === 1 ? "" : "s"}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Mark the whole inbox read.
 *
 * One statement rather than a loop of single updates: the point of the button
 * is to clear a backlog, and twenty round trips would leave a half-cleared
 * inbox behind any failure.
 */
export async function markAllNotificationsReadAction(): Promise<NotificationActionResult> {
  try {
    const ctx = await requireCapability(INBOX_CAPABILITY);

    const now = new Date();
    const updated = await mutateAs(ctx, {
      action: "notification.read_all",
      entityType: "Notification",
      metadata: { staffId: ctx.staffId },
      run: (tx) =>
        tx.notification.updateMany({
          where: { staffId: ctx.staffId, readAt: null },
          data: { readAt: now },
        }),
    });

    if (updated.count === 0) return { ok: true, message: "Nothing unread." };

    revalidatePath(PATH);
    return { ok: true, message: `Marked ${updated.count} as read.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

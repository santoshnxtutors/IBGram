"use server";

import { revalidatePath } from "next/cache";

import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { actorNamesFor } from "@/lib/student/notification-actors";
import { markReadPatch } from "@/lib/student/notifications";
import { isMissingSchema } from "@/lib/student/payments";

/**
 * Mark-read for the student's notification bell (studentplan.md S1).
 *
 * A `"use server"` module is a public POST endpoint, so this file exports only
 * async functions — no types, no constants, which is why the
 * caller infers the result shape instead of importing it.
 *
 * Three rules it keeps, in the order of what they cost when broken:
 *
 *   1. **`updateMany` with the viewer's own id in the `where`, never
 *      `update` by id.** `ids` arrives from the browser and is a CLAIM. A bell
 *      is the easiest surface in a dashboard on which to pass somebody else's
 *      row id, and the answer to that has to be "zero rows changed", not
 *      "another family's notification is now read".
 *   2. **The clock is the server's.** `markReadPatch` is called here rather
 *      than on the client, so a wrong or tampered device clock cannot write a
 *      `readAt` in 2031. It also does the trimming and the de-duplication, so
 *      a list with a blank or a repeated id is one UPDATE of the real ids.
 *   3. **A missing table is refused, not thrown.** P2021/P2022 by code only.
 *      The bell is rendered on a page a parent opens when something is wrong;
 *      an unmigrated `Notification` table must say so in the panel rather than
 *      500 the whole of Home.
 */
export async function markStudentNotificationsRead(
  ids: string[],
): Promise<{ ok: boolean; marked: number; error?: string }> {
  const user = await getStudentUser();
  if (!user) return { ok: false, marked: 0, error: "Sign in again to do that." };

  // `Array.isArray` before the slice: an action argument is whatever the
  // client sent, and `markReadPatch` iterates it.
  const claimed = Array.isArray(ids) ? ids.slice(0, 200) : [];
  const patch = markReadPatch(claimed, Date.now());
  if (patch.ids.length === 0) return { ok: true, marked: 0 };

  try {
    const result = await prisma.notification.updateMany({
      // `readAt: null` as well as the id: marking an already-read row again is
      // a second UPDATE that moves its timestamp for no reason.
      where: { id: { in: patch.ids }, userId: user.id, readAt: null },
      data: { readAt: new Date(patch.readAt) },
    });

    // The server-rendered badge is read on the next load of this page, so it
    // has to be told. The panel updates from its own state immediately.
    revalidatePath("/student");
    return { ok: true, marked: result.count };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, marked: 0, error: "Notifications are not switched on yet." };
    }
    throw error;
  }
}

/**
 * The viewer's own newest notifications, for the bell in the shell on every
 * student page. Keyed to the session user, never to a `?child=`: a parent
 * viewing a child sees their own bell. Newest first, so the day grouping
 * holds; served by `Notification_userId_readAt_createdAt`.
 */
export async function loadMyNotifications(): Promise<{
  ok: boolean;
  now: number;
  /** null when `Notification` is not migrated. */
  rows:
    | {
        id: string;
        kind: string;
        title: string;
        body: string | null;
        href: string | null;
        priority: string;
        subjectType: string | null;
        subjectId: string | null;
        readAt: string | null;
        createdAt: string;
        actor: string | null;
      }[]
    | null;
  truncated: boolean;
}> {
  const now = Date.now();
  const user = await getStudentUser().catch(() => null);
  if (!user) return { ok: false, now, rows: [], truncated: false };

  const TAKE = 20;
  try {
    const rows = await prisma.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: TAKE,
      select: {
        id: true,
        kind: true,
        title: true,
        body: true,
        href: true,
        priority: true,
        subjectType: true,
        subjectId: true,
        readAt: true,
        createdAt: true,
      },
    });
    const actors = await actorNamesFor(rows.map((row) => row.id));
    return {
      ok: true,
      now,
      truncated: rows.length >= TAKE,
      rows: rows.map((row) => ({
        ...row,
        actor: actors.get(row.id) ?? null,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: true, now, rows: null, truncated: false };
    return { ok: false, now, rows: [], truncated: false };
  }
}

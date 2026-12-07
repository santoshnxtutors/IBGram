import "server-only";

import { prisma } from "@/lib/db";

import { getStaffContext, isMissingTableError } from "./access";

/**
 * Reading your own inbox.
 *
 * Every function here resolves the viewer from the session and scopes the
 * query to that `staffId`. None of them accepts a staff id as an argument, and
 * that is the security boundary of this surface rather than a style
 * preference: an inbox that can be addressed by id is an endpoint for reading
 * other people's escalations, handovers and problem notices, and no capability
 * in the model is meant to grant that.
 *
 * The cutover owner signs in with an `env:` staff id and has no StaffMember
 * row, so these queries correctly return nothing for them — notifications
 * belong to staff records, and that account does not have one yet.
 */

export type InboxNotification = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  priority: string;
  subjectType: string | null;
  subjectId: string | null;
  readAt: Date | null;
  createdAt: Date;
};

export type Inbox = {
  rows: InboxNotification[];
  unread: number;
  /** A sentence to show instead of the table. Never a thrown error. */
  error: string | null;
};

/** One screenful and then some. The inbox is a working list, not an archive. */
export const INBOX_LIMIT = 100;

const MIGRATION_PENDING =
  "Notifications are not available on this environment yet — the Phase 4 migration has not been run.";

/**
 * This person's notifications, unread first and newest first.
 *
 * The `nulls: "first"` is load-bearing. Unread rows have `readAt = null`, and
 * Postgres sorts NULLs LAST in an ascending order by default — so the obvious
 * `{ readAt: "asc" }` buries every unread notice underneath the whole read
 * history, which is the opposite of an inbox.
 */
export async function myInbox(limit: number = INBOX_LIMIT): Promise<Inbox> {
  const ctx = await getStaffContext();
  if (!ctx) return { rows: [], unread: 0, error: null };

  try {
    const [rows, unread] = await Promise.all([
      prisma.notification.findMany({
        where: { staffId: ctx.staffId },
        orderBy: [{ readAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
        take: Math.max(1, Math.min(limit, INBOX_LIMIT)),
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
      }),
      prisma.notification.count({ where: { staffId: ctx.staffId, readAt: null } }),
    ]);

    return { rows, unread, error: null };
  } catch (error) {
    return {
      rows: [],
      unread: 0,
      error: isMissingTableError(error)
        ? MIGRATION_PENDING
        : error instanceof Error
          ? error.message
          : "Could not load your inbox.",
    };
  }
}

/**
 * How many unread notices the viewer has.
 *
 * Separate from `myInbox` so a badge in the rail, the dashboard or a header
 * costs one indexed count instead of a hundred rows. Returns 0 for every
 * failure — a decoration must never be the reason a page 500s, and a count
 * that cannot be read is indistinguishable from none for the badge's purpose.
 */
export async function unreadNotificationCount(): Promise<number> {
  const ctx = await getStaffContext();
  if (!ctx) return 0;
  try {
    return await prisma.notification.count({
      where: { staffId: ctx.staffId, readAt: null },
    });
  } catch {
    return 0;
  }
}

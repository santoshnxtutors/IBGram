import "server-only";

import { columnReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

/**
 * `Notification.actorName` (phase14) for these rows: who caused each one, as
 * the writer recorded it. A second, narrow read rather than a column on the
 * bell's main select, so the bell keeps working before the migration lands —
 * then this returns an empty map and the rows read as they always did.
 */
export async function actorNamesFor(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0 || !(await columnReady("Notification", "actorName"))) return new Map();
  const rows = await prisma.notification
    .findMany({ where: { id: { in: [...ids] }, actorName: { not: null } }, select: { id: true, actorName: true } })
    .catch(() => []);
  return new Map(rows.flatMap((row) => (row.actorName ? [[row.id, row.actorName] as const] : [])));
}

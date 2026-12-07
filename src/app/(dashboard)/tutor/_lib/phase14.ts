import { prisma } from "@/lib/db";

/**
 * Has `database/migrations/phase14` been applied here?
 *
 * The tutor writes that set the new columns (`TeachingSession.cancelledBy`,
 * `lateStartMinutes`, `Notification.actorName`, `Payment.sessionId`) run inside
 * transactions, and one failed statement aborts a Postgres transaction — so a
 * P2022 cannot be caught around the single write. Instead the write asks first
 * and leaves the new field out until the columns exist.
 *
 * One `information_schema` read per process: a yes is cached for good (columns
 * are never dropped), a no for a minute so the switch-over is picked up without
 * a restart. Any failure reads as "no", which is the old behaviour.
 */
/** How many of the columns listed in the query below must exist. */
const EXPECTED_COLUMNS = 5;

const RETRY_MS = 60_000;
let ready = false;
let checkedAt = 0;

export async function phase14Ready(): Promise<boolean> {
  if (ready) return true;
  const now = Date.now();
  if (now - checkedAt < RETRY_MS) return false;
  checkedAt = now;
  try {
    const rows = await prisma.$queryRaw<Array<{ n: bigint | number }>>`
      SELECT count(*) AS n FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND (table_name, column_name) IN (
          ('TeachingSession', 'cancelledBy'), ('TeachingSession', 'lateStartMinutes'),
          ('Notification', 'actorName'), ('Payment', 'sessionId'), ('User', 'deletionScheduledFor')
        )`;
    ready = Number(rows[0]?.n ?? 0) === EXPECTED_COLUMNS;
  } catch {
    ready = false;
  }
  return ready;
}

/** Test seam: forget the cached answer. */
export function resetPhase14Probe(): void {
  ready = false;
  checkedAt = 0;
}

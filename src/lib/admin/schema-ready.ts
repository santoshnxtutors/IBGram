import "server-only";

import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";

/**
 * Has a migration landed yet? Asked BEFORE a transaction writes a new column:
 * a statement naming a missing column aborts the whole Postgres transaction,
 * so a try/catch around that one write cannot save the rest of it.
 *
 * Only a positive answer is cached (the column never disappears again); a
 * negative or failed probe is asked again next time, so the console picks the
 * migration up without a restart. `current_schema()`, never 'public': this
 * database's search_path is `ibgram_app`.
 */
const ready = new Set<string>();

export async function columnReady(table: string, column: string): Promise<boolean> {
  const key = `${table}.${column}`;
  if (ready.has(key)) return true;
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}
      ) AS ok
    `;
    if (rows[0]?.ok === true) {
      ready.add(key);
      return true;
    }
  } catch {
    // Transient failure: treat as not ready for this call only.
  }
  return false;
}

export async function tableReady(table: string): Promise<boolean> {
  const key = `${table}.*`;
  if (ready.has(key)) return true;
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = ${table}
      ) AS ok
    `;
    if (rows[0]?.ok === true) {
      ready.add(key);
      return true;
    }
  } catch {
    // As above.
  }
  return false;
}

/** The message every phase-14 surface shows until the migration is applied. */
export const PHASE14_PENDING =
  "This needs the phase14 database migration, which has not been applied yet. Nothing was changed.";

/**
 * Read with the phase14 columns; on P2022 (migration not applied) read again
 * without them. Costs one failed query per read only in that window.
 */
export async function orLegacy<T>(full: () => Promise<T>, legacy: () => Promise<T>): Promise<T> {
  try {
    return await full();
  } catch (error) {
    if (isMissingColumnError(error)) return legacy();
    throw error;
  }
}

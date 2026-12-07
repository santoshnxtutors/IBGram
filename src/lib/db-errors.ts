/**
 * Prisma "the schema has not been migrated yet" predicates, shared by every
 * surface (admin, tutor, student) so none has to import another's internals.
 * Matched by code only, never by message text.
 */

/** Prisma's "table does not exist" (P2021), and the raw Postgres 42P01 it wraps. */
export function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01") return true;
  // Prisma wraps the driver error; the cause carries the SQLSTATE.
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingTableError(cause));
}

/** Prisma's "column does not exist" (P2022) and the raw Postgres 42703. */
export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2022" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingColumnError(cause));
}

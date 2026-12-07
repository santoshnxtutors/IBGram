/**
 * Pure parts of "merge duplicate students": who may be merged, and which rows
 * can move without breaking a unique constraint on the survivor.
 */
export type MergeParty = { id: string; deletedAt: Date | null; isTutor: boolean; isStaff: boolean } | null;

export function mergeRefusal(survivor: MergeParty, duplicate: MergeParty): string | null {
  if (!survivor) return "The student you are merging into no longer exists.";
  if (!duplicate) return "No student matches that duplicate. Use their account id, email or username.";
  if (survivor.id === duplicate.id) return "That is the same account. Pick the duplicate, not this student.";
  if (survivor.deletedAt) return "This student is deleted, so nothing can be merged into it.";
  if (duplicate.deletedAt) return "The duplicate is already deleted.";
  if (survivor.isTutor || duplicate.isTutor) return "One of these accounts is a tutor. Only two student accounts can be merged.";
  if (survivor.isStaff || duplicate.isStaff) return "One of these accounts is a staff login. Staff accounts are never merged.";
  return null;
}

/** Rows whose key the survivor already holds would violate a unique index if moved. */
export function splitByConflict<T>(rows: readonly T[], key: (row: T) => string, taken: ReadonlySet<string>) {
  const move: T[] = [];
  const conflict: T[] = [];
  for (const row of rows) (taken.has(key(row)) ? conflict : move).push(row);
  return { move, conflict };
}

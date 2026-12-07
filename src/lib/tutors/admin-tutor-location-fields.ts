import type { TutorLocationPriority } from "@/lib/tutor-data";
import type { TutorMode } from "./tutor-location-matching";

export type AdminTutorLocationDraft = {
  primaryCity: string;
  primaryCitySlug: string;
  availableCities: string[];
  availableAreas: string[];
  availableSectors: string[];
  availableSocieties: string[];
  nearbySchools: string[];
  tutoringModes: TutorMode[];
  travelNotes?: string;
  priority: TutorLocationPriority;
};

export const adminTutorLocationFields = [
  "primaryCity",
  "primaryCitySlug",
  "availableCities",
  "availableAreas",
  "availableSectors",
  "availableSocieties",
  "nearbySchools",
  "tutoringModes",
  "travelNotes",
  "priority",
] as const;

export function validateAdminTutorLocationDraft(draft: AdminTutorLocationDraft): string[] {
  const errors: string[] = [];

  if (!draft.primaryCity.trim()) errors.push("Primary city is required.");
  if (!draft.primaryCitySlug.trim()) errors.push("Primary city slug is required.");
  if (!draft.availableCities.length) errors.push("At least one service city is required.");
  if (!draft.tutoringModes.length) errors.push("Select at least one tutoring mode.");
  if (!["primary", "secondary", "online_only"].includes(draft.priority)) errors.push("Priority must be primary, secondary or online_only.");

  return errors;
}

/* -------------------------------------------------------------------------- */
/* Which location IS the tutor's city                                         */
/* -------------------------------------------------------------------------- */

/**
 * The "it always says Gurgaon and admin cannot change it" bug, in three parts.
 *
 * 1. Every `TutorLocation` row is written with `priority: 0`, so
 *    `orderBy: { priority: "asc" }` + `locations[0]` was a TIE. Postgres
 *    returns tied rows in whatever order it likes, so the city on a profile
 *    could differ between two reads of the same data.
 * 2. Nothing ever set `isPrimary`, so there was no answer to pick.
 * 3. The tutor PATCH deletes and recreates every location row on save, which
 *    threw away any answer an operator did give.
 *
 * These helpers are the fix, and they are pure so the fix is testable without
 * a database: `pickPrimaryLocation` reads deterministically,
 * `planPrimaryFlip` says what a flip has to write, and `markPrimaryRow`
 * carries the operator's choice across a rebuild.
 */

export type PrimaryCandidate = {
  id: string;
  isPrimary?: boolean | null;
  priority?: number | null;
};

/**
 * The one row that is this tutor's city.
 *
 * `isPrimary` first, then the lowest `priority`, then the id — so the answer
 * is the same on every read even when the flag has never been set and every
 * priority is 0.
 */
export function pickPrimaryLocation<T extends PrimaryCandidate>(rows: readonly T[]): T | null {
  if (rows.length === 0) return null;
  const ranked = [...rows].sort((left, right) => {
    const flag = Number(Boolean(right.isPrimary)) - Number(Boolean(left.isPrimary));
    if (flag !== 0) return flag;
    const order = (left.priority ?? 0) - (right.priority ?? 0);
    if (order !== 0) return order;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return ranked[0] ?? null;
}

export type PrimaryFlip = {
  /** Rows to clear FIRST. A partial unique index rejects two true rows. */
  clear: string[];
  /** The row to set true. */
  set: string;
};

/**
 * What flipping the primary city has to write, in order.
 *
 * Returns `null` when the target is not one of this tutor's rows — the caller
 * answers 404 rather than writing a flag onto somebody else's location.
 * Idempotent: re-picking the row that is already primary returns an empty
 * `clear` and the same `set`, so the caller still ends with exactly one.
 */
export function planPrimaryFlip(
  rows: readonly PrimaryCandidate[],
  targetId: string,
): PrimaryFlip | null {
  if (!rows.some((row) => row.id === targetId)) return null;
  return {
    clear: rows.filter((row) => row.isPrimary && row.id !== targetId).map((row) => row.id),
    set: targetId,
  };
}

export type LocationPlace = {
  citySlug?: string | null;
  areaSlug?: string | null;
  sectorSlug?: string | null;
  societySlug?: string | null;
};

/**
 * A location's place, as a string that survives a delete-and-recreate.
 *
 * Row ids do not: the tutor PATCH rewrites every location row from the
 * editor's text fields, so the only way to keep "Sector 56 is the primary one"
 * across a save is to match on the place itself.
 */
export function placeKey(row: LocationPlace): string {
  return [row.citySlug, row.areaSlug, row.sectorSlug, row.societySlug].map((part) => part ?? "").join("|");
}

/**
 * Stamp `isPrimary` on exactly one of a freshly built set of location rows.
 *
 * `keepKey` is the `placeKey` of the row that was primary before the rebuild.
 * When that place is still in the set it stays primary; otherwise the first
 * row takes it. Never zero rows: a tutor with locations and no primary is the
 * tie this whole module exists to remove.
 */
export function markPrimaryRow<T extends LocationPlace>(
  rows: readonly T[],
  keepKey: string | null,
): Array<T & { isPrimary: boolean }> {
  const keptIndex = keepKey == null ? -1 : rows.findIndex((row) => placeKey(row) === keepKey);
  const primaryIndex = keptIndex >= 0 ? keptIndex : 0;
  return rows.map((row, index) => ({ ...row, isPrimary: index === primaryIndex }));
}

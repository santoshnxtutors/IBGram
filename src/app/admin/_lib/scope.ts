/**
 * Scope: where a staff member may act.
 *
 * Pure logic, no database and no React, so the rules can be unit-tested
 * exhaustively — this is the layer that decides whether a Gurgaon operator can
 * open a Mumbai lead, and getting it wrong is a data-exposure bug rather than a
 * cosmetic one.
 */

export const SCOPE_KINDS = ["country", "state", "city", "area", "team"] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

export type ScopeRow = {
  kind: string;
  refId: string;
  startedAt?: Date | string | null;
  endedAt?: Date | string | null;
};

/** What a request is asking to touch. */
export type ScopeRef = {
  kind: ScopeKind;
  refId: string;
  /** Broader places this ref sits inside, nearest-first (area → city → state). */
  ancestors?: Array<{ kind: ScopeKind; refId: string }>;
};

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A scope row counts only between its start and end dates. */
export function isScopeActive(row: ScopeRow, now: Date = new Date()): boolean {
  const started = toDate(row.startedAt);
  if (started && started.getTime() > now.getTime()) return false;
  const ended = toDate(row.endedAt);
  if (ended && ended.getTime() <= now.getTime()) return false;
  return true;
}

export function activeScopes(rows: readonly ScopeRow[], now: Date = new Date()): ScopeRow[] {
  return rows.filter((row) => isScopeActive(row, now));
}

/**
 * Is a person with these scopes allowed to touch `target`?
 *
 * Four rules, in order:
 *   1. NO scope rows at all means unscoped — allowed everywhere. This is how an
 *      owner or a lead works.
 *   2. Scope rows that have ALL expired deny everything. This distinction is
 *      the whole point: an earlier version collapsed both cases into
 *      `active.length === 0` and returned true, so letting a city scope lapse
 *      silently promoted that person to every city. Expiry must remove access,
 *      never widen it.
 *   3. An exact kind+refId match allows it.
 *   4. A scope on any ANCESTOR of the target allows it: someone scoped to a
 *      city can act on an area inside that city. The reverse is never true —
 *      an area scope does not grant the whole city.
 */
export function isWithinScope(
  scopes: readonly ScopeRow[],
  target: ScopeRef | null | undefined,
  now: Date = new Date(),
): boolean {
  // Rule 1: genuinely unscoped.
  if (scopes.length === 0) return true;

  const active = activeScopes(scopes, now);
  // Rule 2: scoped, but nothing currently in force.
  if (active.length === 0) return false;
  // A scoped person asking for something with no place attached is refused:
  // an unscoped surface would otherwise leak every city's rows to them.
  if (!target) return false;

  const owned = new Set(active.map((row) => `${row.kind}:${row.refId}`));
  if (owned.has(`${target.kind}:${target.refId}`)) return true;

  for (const ancestor of target.ancestors ?? []) {
    if (owned.has(`${ancestor.kind}:${ancestor.refId}`)) return true;
  }
  return false;
}

/**
 * The scope rows to use as a database filter, grouped by kind.
 * Empty object means "no filter" (unscoped).
 */
export function scopeFilter(
  scopes: readonly ScopeRow[],
  now: Date = new Date(),
): Partial<Record<ScopeKind, string[]>> {
  const out: Partial<Record<ScopeKind, string[]>> = {};
  for (const row of activeScopes(scopes, now)) {
    if (!(SCOPE_KINDS as readonly string[]).includes(row.kind)) continue;
    const kind = row.kind as ScopeKind;
    (out[kind] ??= []).push(row.refId);
  }
  return out;
}

/**
 * True when the person may act anywhere.
 *
 * Only an empty scope list counts. A list whose rows have all expired is NOT
 * unscoped — it grants nothing (see rule 2 in isWithinScope).
 */
export function isUnscoped(scopes: readonly ScopeRow[], now: Date = new Date()): boolean {
  void now;
  return scopes.length === 0;
}

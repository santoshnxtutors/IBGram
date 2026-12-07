/**
 * Which `(dashboard)` paths the maintenance notice is allowed to stand in for.
 *
 * Everything except the classroom, and the classroom is the exception for a
 * reason that is not symmetry with `DashboardFrame`:
 *
 *   - A lesson in progress is the one thing here that cannot be picked up
 *     later. A booking page, a profile, an earnings table — all of those are
 *     still there afterwards. Two people on a call are not.
 *   - The notice only ever renders because `maintenanceState()` read the
 *     database successfully, so the rows `joinStudio` needs are reachable too.
 *     Letting the room through is not a promise made on a dead backend; if the
 *     join genuinely cannot be decided, `/studio` refuses with its own screen
 *     rather than with a sentence about calendars.
 *   - And the notice says classes already booked are unaffected. Replacing a
 *     live classroom with that sentence is the contradiction this exists to
 *     stop.
 *
 * Deliberately no directive: the gate that uses this is a client component, the
 * layout that feeds it is a server one, and the predicate is the part worth
 * testing without either.
 */

/** Trailing slashes are on in this app, so every pathname arrives with one. */
function trim(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

export function maintenanceApplies(pathname: string): boolean {
  const path = trim(pathname);

  // Exact match plus a slash-terminated prefix, so a future sibling route whose
  // name merely starts with "studio" is still covered by maintenance.
  return !(path === "/studio" || path.startsWith("/studio/"));
}

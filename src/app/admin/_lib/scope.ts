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

/**
 * The list surfaces a territory scope narrows. `work` (the work queue) has no
 * place of its own, so only record reach narrows it.
 */
export type ScopedSurface = "tutors" | "students" | "demand" | "leads" | "reviews" | "payments" | "demos" | "work";

/**
 * Record reach (vertical data scope), the shape `StaffContext.reach` carries.
 * Kept structural here so this file stays import-free.
 */
export type ReachScope = { mode: "all" | "team" | "own"; staffIds: readonly string[]; teamIds: readonly string[] };

/** Who is asking, as far as the filters care. `reach` absent means "all". */
export type ScopeViewer = { scopes: readonly ScopeRow[]; staffId?: string; reach?: ReachScope | null };

/** True when this viewer's reach narrows `surface`. */
export function reachApplies(viewer: Pick<ScopeViewer, "reach">, surface: ScopedSurface): boolean {
  const mode = viewer.reach?.mode;
  return (mode === "own" || mode === "team") && (surface === "demand" || surface === "work");
}

/**
 * The owned-record half of the filter: the leads and work items this person
 * may see by reach, or null when reach does not narrow this surface.
 *
 *   own:  assigned to them.
 *   team: assigned to anyone in their team (themselves, their reporting line,
 *         their teammates), or a lead routed to one of their teams.
 *
 * An unassigned row belongs to nobody's team, so only "all" sees it: the
 * routing rules and the lead who assigns it are how it reaches someone.
 */
function reachWhere(viewer: ScopeViewer, surface: ScopedSurface): Where | null {
  if (!reachApplies(viewer, surface)) return null;
  const reach = viewer.reach!;
  const self = viewer.staffId ?? reach.staffIds[0];
  // No id to match on: fail closed rather than fall open.
  if (!self) return NO_ROWS;
  const people = reach.mode === "own" ? [self] : unique([self, ...reach.staffIds]);
  if (surface === "work") return { assigneeId: { in: people } };
  const teams = reach.mode === "team" ? unique([...reach.teamIds]) : [];
  return teams.length
    ? { OR: [{ ownerId: { in: people } }, { teamId: { in: teams } }] }
    : { ownerId: { in: people } };
}

/** Matches no row: scoped, but nothing on this surface is in their territory. */
export const NO_ROWS: Record<string, unknown> = { id: { in: [] } };

type Where = Record<string, unknown>;

/**
 * ponytail: one alias pair, the one this business lives in (the proxy already
 * 301s gurgaon URLs to gurugram). Move to a table if a second city renames.
 */
const CITY_ALIASES: Record<string, string[]> = { gurgaon: ["gurugram"], gurugram: ["gurgaon"] };

const unique = (values: string[]) => [...new Set(values)];

/** A city slug as people type it: "new-delhi", "new delhi", and its alias. */
function cityForms(slugs: readonly string[]): string[] {
  return unique(
    slugs.flatMap((slug) => [slug, ...(CITY_ALIASES[slug] ?? [])]).flatMap((slug) => [slug, slug.replace(/-/g, " ")]),
  );
}

/** A free-text city column, compared without case. */
function freeTextCity(column: string, slugs: readonly string[]): Where[] {
  return cityForms(slugs).map((value) => ({ [column]: { equals: value, mode: "insensitive" } }));
}

/**
 * A page path naming the place as a URL segment: /gurgaon/…, /ib-tutor-in-gurgaon/,
 * /gurgaon-ib-tutors/. The contact form records only the page it was sent from,
 * so this is the one place a lead carries.
 */
function pagePath(column: string, slugs: readonly string[]): Where[] {
  return unique(slugs.flatMap((slug) => [slug, ...(CITY_ALIASES[slug] ?? [])])).flatMap((slug) =>
    [`/${slug}/`, `-${slug}/`, `/${slug}-`].map((part) => ({ [column]: { contains: part, mode: "insensitive" } })),
  );
}

const anyOf = (clauses: Where[]): Where | null =>
  clauses.length === 0 ? null : clauses.length === 1 ? clauses[0]! : { OR: clauses };

/**
 * The rows of `surface` this person may see, as a Prisma `where`, or null for
 * "no filter" (unscoped: owners and global staff).
 *
 * The SQL twin of `isWithinScope`, with the same fail-closed rules: scope rows
 * that have all ended match nothing, and a scope kind a surface has no column
 * for adds nothing. A row with no place on it (a lead from /contact-us/, a
 * student with no city) is outside every territory.
 *
 *   - tutors: any of their locations, by city/area slug, state or country.
 *   - students, demand: the free-text city, by name or slug; demand also by team
 *     and by the page the enquiry came from.
 *   - leads: the page the enquiry came from.
 *   - reviews: the tutor's place. payments, demos: the tutor's or the student's.
 *
 * ponytail: a state or country scope reaches the free-text city columns only
 * once a City lookup maps it to city names; add one when someone is scoped by
 * state rather than city. Tutors already resolve it through their locations.
 */
export function scopeWhere(ctx: ScopeViewer, surface: ScopedSurface, now: Date = new Date()): Where | null {
  const territory = territoryWhere(ctx, surface, now);
  const reach = reachWhere(ctx, surface);
  if (!territory) return reach;
  if (!reach) return territory;
  return { AND: [territory, reach] };
}

/** The territory half of `scopeWhere`: city, state, country, area, team. */
function territoryWhere(ctx: { scopes: readonly ScopeRow[] }, surface: ScopedSurface, now: Date): Where | null {
  if (isUnscoped(ctx.scopes)) return null;
  // The work queue has no place on it; territory does not narrow it.
  if (surface === "work") return null;

  const by = scopeFilter(ctx.scopes, now);
  const slugs = (kind: ScopeKind) => unique((by[kind] ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean));
  const cities = slugs("city");
  const areas = slugs("area");
  const states = slugs("state");
  const countries = slugs("country");
  // Team ids are cuids, so case matters.
  const teams = unique((by.team ?? []).map((v) => v.trim()).filter(Boolean));

  const tutorLocation = anyOf([
    ...(cities.length ? [{ citySlug: { in: cityForms(cities).filter((v) => !v.includes(" ")) } }] : []),
    ...(areas.length ? [{ areaSlug: { in: areas } }] : []),
    ...(states.length ? [{ city: { state: { slug: { in: states } } } }] : []),
    ...(countries.length
      ? [
          {
            city: {
              country: {
                OR: [{ slug: { in: countries } }, { code: { in: unique([...countries, ...countries.map((c) => c.toUpperCase())]) } }],
              },
            },
          },
        ]
      : []),
  ]);
  const tutor = tutorLocation ? { locations: { some: tutorLocation } } : null;
  const student = anyOf(freeTextCity("city", cities));
  const viaPeople = (tutorRelation: string) =>
    anyOf([
      ...(tutor ? [{ [tutorRelation]: { is: tutor } }] : []),
      ...(student ? [{ student: { is: { studentProfile: { is: student } } } }] : []),
    ]);

  const clause: Record<ScopedSurface, () => Where | null> = {
    tutors: () => tutor,
    students: () => student,
    demand: () =>
      anyOf([
        ...freeTextCity("city", cities),
        ...pagePath("source", [...cities, ...areas]),
        ...(teams.length ? [{ teamId: { in: teams } }] : []),
      ]),
    leads: () => anyOf(pagePath("sourcePage", [...cities, ...areas])),
    reviews: () => (tutor ? { tutor: { is: tutor } } : null),
    payments: () => viaPeople("tutorRef"),
    demos: () => viaPeople("tutor"),
    work: () => null,
  };
  return clause[surface]() ?? NO_ROWS;
}

/** AND a scope clause onto a `where`; null (unscoped) leaves it untouched. */
export function withScope<W extends object>(where: W, scope: Where | null): W {
  if (!scope) return where;
  return (Object.keys(where).length === 0 ? scope : { AND: [where, scope] }) as W;
}

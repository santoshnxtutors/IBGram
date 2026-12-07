/**
 * What people searched for and whether we could serve it.
 *
 * Pure, like the router and the funnel: no Prisma, no clock reads, no React.
 * The normalised term IS the feature, so it lives here rather than inside the
 * page or the writer. Two different sides of the app compute it — the student
 * dashboard writes it onto every row, the admin console reads it back as the
 * grouping key — and they must agree character for character. One of them
 * lowercasing under a locale, or collapsing tabs but not non-breaking spaces,
 * splits "ib maths" into two backlog entries with half the volume each, and a
 * backlog ranked by volume then ranks neither of them.
 */

/**
 * The grouping key: lowercased, whitespace collapsed, trimmed.
 *
 * `toLowerCase`, never `toLocaleLowerCase`: under a Turkish locale the latter
 * maps "I" to "ı", so the same term typed by the same person would group under
 * a different key depending on which machine computed it. A grouping key must
 * not depend on where it ran.
 *
 * Collapse before trim, so a term of nothing but spaces reduces to "" and the
 * writer's emptiness check catches it.
 */
export function normaliseTerm(term: string): string {
  return term.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Shortest term worth a row. One character is a keystroke, not a question. */
export const MIN_TERM_LENGTH = 2;

/**
 * Longest term stored. `SearchLog.term` is free text straight from a browser,
 * and nothing between the input and the column caps it — a pasted document
 * would otherwise become a row nobody can read in a table nobody can scroll.
 */
export const MAX_TERM_LENGTH = 200;

/**
 * How long one normalised term stays deduped inside a browsing session.
 *
 * Long enough that scrolling back to the search box and retyping the same
 * thing does not inflate the volume; short enough that somebody genuinely
 * hunting for the same subject across a session is still counted twice.
 */
export const REPEAT_WINDOW_MS = 10 * 60 * 1000;

/**
 * How long the typing must stop before a search is recorded.
 *
 * The tutor list filters as you type, so without this "chemistry" writes nine
 * rows, eight of them prefixes nobody searched for. The backlog is ranked by
 * volume, so that noise would outrank real demand.
 */
export const SEARCH_LOG_DELAY_MS = 900;

/** Is this normalised term a question, rather than a keystroke or nothing? */
export function isLoggableTerm(normalised: string): boolean {
  return normalised.length >= MIN_TERM_LENGTH;
}

/**
 * Should this search be written at all?
 *
 * The caller holds the "already logged" clock — a Map in the browser, not an
 * object, so a term like `__proto__` is a key and not a prototype lookup.
 * A `lastLoggedAt` in the future (a corrected client clock) reads as "logged
 * recently" and suppresses, which is the safe direction: the cost of missing
 * one row is nothing, the cost of a loop writing thousands is a dead table.
 */
export function shouldLogSearch(
  normalised: string,
  lastLoggedAt: number | undefined,
  now: number,
  windowMs: number = REPEAT_WINDOW_MS,
): boolean {
  if (!isLoggableTerm(normalised)) return false;
  if (lastLoggedAt === undefined) return true;
  return now - lastLoggedAt >= windowMs;
}

/** One `SearchLog` row, as the console reads it. */
export type SearchRow = {
  term: string;
  normalised: string;
  resultCount: number;
  city?: string | null;
  curriculum?: string | null;
  createdAt: Date;
};

/** One line of the SEO backlog. */
export type SearchGap = {
  /** The grouping key. */
  normalised: string;
  /** The most recent raw term in the group — what a person actually typed. */
  term: string;
  searches: number;
  /** Searches in this group that came back with nothing. */
  zeroResults: number;
  /** The most results this term has ever returned. 0 means never served. */
  bestResultCount: number;
  firstSeen: Date;
  lastSeen: Date;
  /** Facets recorded with the search, deduped and sorted. */
  cities: string[];
  curricula: string[];
  /** Never served: every search for this term returned nothing. */
  unmet: boolean;
};

/** A non-empty trimmed facet, or null. Blank and whitespace are "not recorded". */
function facet(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

/** A result count that can be compared and summed, whatever the row holds. */
function countOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/**
 * Where a gap sits in the backlog. Lower is more urgent.
 *
 *   0 — never served. These are the pages that should exist.
 *   1 — sometimes nothing. We have something, but it is not always found.
 *   2 — always served. Here for context, not for the backlog.
 *
 * The middle tier exists because without it a term searched twenty times that
 * failed eighteen of them sorts below a fully served term searched twenty-one
 * times, purely on volume.
 */
function tierOf(gap: SearchGap): 0 | 1 | 2 {
  if (gap.bestResultCount === 0) return 0;
  return gap.zeroResults > 0 ? 1 : 2;
}

/**
 * Group raw rows into the ranked backlog.
 *
 * The stored `normalised` is re-normalised rather than trusted. It costs a
 * microsecond per row and it makes the console immune to a row written by an
 * older writer, a migration or a hand-typed insert whose key does not match
 * what today's `normaliseTerm` produces — which would otherwise show up as the
 * same search listed twice with its volume split.
 *
 * Rows whose term normalises to nothing are dropped, not grouped under "".
 * An empty key is not a search anybody made.
 */
export function groupSearches(rows: readonly SearchRow[]): SearchGap[] {
  const groups = new Map<string, SearchGap>();

  for (const row of rows) {
    const key = normaliseTerm(row.normalised || row.term || "");
    if (!isLoggableTerm(key)) continue;

    const results = countOf(row.resultCount);
    const city = facet(row.city);
    const curriculum = facet(row.curriculum);

    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        normalised: key,
        term: row.term,
        searches: 1,
        zeroResults: results === 0 ? 1 : 0,
        bestResultCount: results,
        firstSeen: row.createdAt,
        lastSeen: row.createdAt,
        cities: city ? [city] : [],
        curricula: curriculum ? [curriculum] : [],
        unmet: results === 0,
      });
      continue;
    }

    existing.searches += 1;
    if (results === 0) existing.zeroResults += 1;
    if (results > existing.bestResultCount) existing.bestResultCount = results;
    existing.unmet = existing.bestResultCount === 0;
    if (row.createdAt > existing.lastSeen) {
      existing.lastSeen = row.createdAt;
      // The raw term follows the newest row, so whoever renders it shows the
      // capitalisation and spacing somebody most recently typed. The console's
      // "Searched for" column shows `normalised` instead — the key is what you
      // paste into a keyword tool — so today this field is carried, not drawn.
      existing.term = row.term;
    }
    if (row.createdAt < existing.firstSeen) existing.firstSeen = row.createdAt;
    if (city && !existing.cities.includes(city)) existing.cities.push(city);
    if (curriculum && !existing.curricula.includes(curriculum)) existing.curricula.push(curriculum);
  }

  const gaps = [...groups.values()];
  for (const gap of gaps) {
    gap.cities.sort((a, b) => a.localeCompare(b));
    gap.curricula.sort((a, b) => a.localeCompare(b));
  }

  return gaps.sort(
    (a, b) =>
      tierOf(a) - tierOf(b) ||
      b.searches - a.searches ||
      b.lastSeen.getTime() - a.lastSeen.getTime() ||
      // Last resort so the order is total: two identical-looking rows must not
      // swap places between renders of the same data.
      a.normalised.localeCompare(b.normalised),
  );
}

export type GapSummary = {
  /** Rows counted — searches, not terms. */
  searches: number;
  /** Distinct normalised terms. */
  terms: number;
  /** Terms we have never served. */
  unmetTerms: number;
  /** Searches that returned nothing, across every term. */
  unmetSearches: number;
};

/** Totals for the metric rail, counted from the same grouping the table shows. */
export function summariseGaps(gaps: readonly SearchGap[]): GapSummary {
  let searches = 0;
  let unmetTerms = 0;
  let unmetSearches = 0;

  for (const gap of gaps) {
    searches += gap.searches;
    unmetSearches += gap.zeroResults;
    if (gap.unmet) unmetTerms += 1;
  }

  return { searches, terms: gaps.length, unmetTerms, unmetSearches };
}

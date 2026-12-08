/**
 * The Tutors page's state, which is the URL (studentplan.md §S3).
 *
 * Pure. No React, no Prisma, no clock.
 *
 * ## Why the URL and not component state
 *
 * §S3's "done when" is explicit: *"shortlist and comparison survive a reload
 * and are shareable to a parent by link"*. A `useState` filter panel satisfies
 * neither — a reload empties it and there is nothing to send. Putting all of
 * it in the query string gets both for free, and makes the whole page a server
 * component: the filters run against the database read rather than against
 * whatever subset a client fetch happened to have.
 *
 * It also means a plain `<form method="get">` is the entire filter mechanism.
 * No controlled inputs, no submit handler, no client bundle for the part of
 * the page that is a form.
 */

import type { AvailabilityWindow, FilterableTutor, TeachingMode, TutorFilters } from "@/lib/student/tutor-filters";
import { buildTutorComparePath } from "@/lib/tutor-compare-url";
import type { AttainmentBand } from "@/lib/student/week";

/** What Next hands a page. A repeated key arrives as an array. */
export type RawParams = Record<string, string | string[] | undefined>;

export const MODES: readonly TeachingMode[] = ["online", "home", "hybrid"];

/** `TutorCurriculum.curriculum` — the enum's three values. */
export const CURRICULA = ["IB", "IGCSE", "BOTH"] as const;

export const DAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
] as const;

/** Every value for one key, flattened, trimmed and de-duplicated. */
export function values(raw: RawParams, key: string): string[] {
  const held = raw[key];
  const list = held === undefined ? [] : Array.isArray(held) ? held : [held];
  return [
    ...new Set(
      list
        // A single field may still arrive comma-joined, which is how a
        // hand-edited or shared link tends to be written.
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * The first value for one key, or null — NOT split on commas.
 *
 * Deliberately not `values(raw, key)[0]`, which is what it was until a test
 * caught it: the comma split belongs to the multi-value facets, and applying
 * it to a single-value key turns a budget of `2,000` into `2` and a search for
 * `maths, physics` into `maths`. The first is a money bug — a floor of ₹2
 * matches every tutor while reading as a filter that is working.
 */
export function value(raw: RawParams, key: string): string | null {
  const held = raw[key];
  const first = Array.isArray(held) ? held[0] : held;
  const trimmed = (first ?? "").trim();
  return trimmed || null;
}

/** `"HH:MM"`, or null. Anything else is not a time and is dropped, not guessed. */
function clock(input: string | null): string | undefined {
  if (!input) return undefined;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(input) ? input : undefined;
}

/**
 * A budget bound.
 *
 * Kept as a STRING, because `filterTutors` compares `Decimal`s and parsing to
 * a float here would be the one place this page did arithmetic on money.
 *
 * Thousands separators and spaces are stripped first: `2,000` is how a rupee
 * figure is written, and refusing it would hide every tutor from a student who
 * typed their budget the normal way. Anything still not a plain number after
 * that is dropped entirely — a stray character must narrow nothing rather
 * than narrow to the wrong number.
 */
function money(input: string | null): string | null {
  if (!input) return null;
  const cleaned = input.replace(/[,\s]/g, "");
  return /^\d+(\.\d{1,2})?$/.test(cleaned) ? cleaned : null;
}

/**
 * The URL as filters.
 *
 * `timeZone` is the viewer's, submitted by a hidden field. With no zone there
 * is no availability facet at all — not a default of `Asia/Kolkata`, which
 * would show a family in Dubai the wrong hours and look like a confident
 * answer while doing it.
 */
export function parseFilters(raw: RawParams): TutorFilters {
  const days = values(raw, "day")
    .map((entry) => Number(entry))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);

  const timeZone = value(raw, "tz");
  const from = clock(value(raw, "from"));
  const to = clock(value(raw, "to"));

  const windows: AvailabilityWindow[] = days.map((dayOfWeek) => ({
    dayOfWeek,
    startTime: from,
    endTime: to,
  }));

  return {
    curriculum: values(raw, "curriculum"),
    subject: values(raw, "subject"),
    grade: values(raw, "grade"),
    mode: values(raw, "mode").filter((entry): entry is TeachingMode =>
      (MODES as readonly string[]).includes(entry),
    ),
    city: values(raw, "city"),
    area: values(raw, "area"),
    language: values(raw, "language"),
    budgetMin: money(value(raw, "min")),
    budgetMax: money(value(raw, "max")),
    availability: timeZone && windows.length > 0 ? { timeZone, windows } : null,
  };
}

/** The shortlist, in the order the student added them. */
export function parseShortlist(raw: RawParams): string[] {
  return values(raw, "shortlist");
}

/**
 * The free-text box that was already here.
 *
 * Not a facet in `filterTutors` on purpose — it matches a NAME, which is not a
 * property of the tuition. It runs after the facets, so the two intersect.
 */
export function parseQuery(raw: RawParams): string {
  return (value(raw, "q") ?? "").trim();
}

/** Does this tutor match the typed text? Name, headline or subject, as before. */
export function matchesQuery(tutor: FilterableTutor, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return (
    tutor.displayName.toLowerCase().includes(needle) ||
    (tutor.headline ?? "").toLowerCase().includes(needle) ||
    tutor.subjectSlugs.some((slug) => slug.toLowerCase().includes(needle))
  );
}

/** How many facets are narrowing the list right now. Drives the "Clear" link. */
export function activeFacetCount(raw: RawParams): number {
  return (
    ["curriculum", "subject", "grade", "mode", "city", "area", "language", "day"].filter(
      (key) => values(raw, key).length > 0,
    ).length +
    [value(raw, "min"), value(raw, "max"), parseQuery(raw) || null].filter(Boolean).length
  );
}

/**
 * The same URL with one shortlist id added or removed.
 *
 * Every other parameter is carried over, so adding a tutor to the shortlist
 * does not silently reset the filters the student spent a minute setting.
 * `tz` is carried too — dropping it would turn the availability facet off on
 * the next click.
 */
export function toggleShortlistHref(raw: RawParams, path: string, tutorId: string): string {
  const current = parseShortlist(raw);
  const next = current.includes(tutorId)
    ? current.filter((id) => id !== tutorId)
    : [...current, tutorId];

  const params = new URLSearchParams();
  for (const [key, held] of Object.entries(raw)) {
    if (key === "shortlist") continue;
    for (const entry of Array.isArray(held) ? held : held === undefined ? [] : [held]) {
      if (entry) params.append(key, entry);
    }
  }
  if (next.length) params.set("shortlist", next.join(","));

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * How many tutors a shortlist holds.
 *
 * Three, because the comparison is read on a phone: §4.6 calls mobile the
 * primary surface, and a four-column table at 360px is either a sideways
 * scroll or four unreadable columns.
 */
export const SHORTLIST_CAP = 3;

/**
 * The public comparison page for this shortlist.
 *
 * §S3 says reuse `src/components/tutor-compare/` rather than rebuilding it.
 * That page reads `Tutor.id` straight out of the path — the same ids a
 * shortlist holds — so the reuse is a link, and a link is the thing a parent
 * can actually be sent. The row DEFINITIONS are reused as well:
 * `shortlistCompare()` builds the same eight rows `ComparisonView` renders,
 * which is why the two views cannot disagree.
 *
 * Two ids, not all of them: `ComparisonView` compares a pair, and the button
 * that opens this says so rather than quietly dropping the third.
 */
export function compareHref(shortlist: readonly string[]): string | null {
  const ids = shortlist.filter(Boolean).slice(0, 2);
  return ids.length < 2 ? null : buildTutorComparePath(ids);
}

/**
 * The attainment band for one of "My tutors", matched on the class subject
 * (lowercased, trimmed). Null when there is none, or the band is not a real
 * 1-7 score — the row then shows nothing rather than a "0".
 */
export function bandFor(
  bands: readonly AttainmentBand[] | null,
  subject: string | null,
): AttainmentBand | null {
  const key = subject?.trim().toLowerCase();
  if (!key || !bands) return null;
  const hit = bands.find((entry) => entry.subject.trim().toLowerCase() === key);
  return hit && hit.band >= 1 ? hit : null;
}

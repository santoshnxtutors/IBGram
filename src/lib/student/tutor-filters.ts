/**
 * "Find a tutor" — the filters, and the shortlist comparison.
 *
 * studentplan.md §S3. Pure: no Prisma, no `server-only`, no clock of its own.
 * The loader flattens `Tutor` + `TutorSubject` + `TutorCurriculum` +
 * `TutorLocation` + `TutorProfile` + `TutorAvailability` into
 * `FilterableTutor[]` and hands the array in; nothing here fetches.
 *
 * ## The one rule of this module: unknown never matches
 *
 * If a tutor's row cannot *prove* they satisfy a filter, they are not shown.
 * No rate recorded and a budget is set → excluded. No level recorded and a
 * grade is set → excluded. No availability rows and a time window is set →
 * excluded.
 *
 * The tempting alternative — "include them, the data is probably just thin" —
 * turns every filter into a suggestion. A student who filtered to "under
 * ₹2,000" and gets quoted ₹5,000 has been lied to by the interface, and that
 * is a worse outcome than a short list, because the short list has a cure:
 * `invite`. An empty result is the invite state (§S3's "Request a different
 * tutor"), which is a real answer. A padded result is not.
 *
 * The inverse rule matters just as much: an **empty filter value is not a
 * filter**. `""`, `[]`, `null` and `undefined` all mean "no opinion" and
 * narrow nothing. The classic version of this bug is a select whose
 * placeholder submits `""`, which then matches no tutor's subject slug and
 * empties the entire directory the moment the page loads.
 *
 * ## Why `now` is required
 *
 * `TutorAvailability.effectiveFrom/effectiveTo` mean a slot can have stopped
 * applying, and the viewer's timezone offset against the tutor's depends on
 * which side of a DST change we are on. Both need the time, so the time is a
 * parameter — two callers in the same request cannot then disagree about it.
 */

import { MoneyError, formatMoney, toMoney } from "@/lib/money/decimal";
import { isValidTimeZone, offsetMinutes } from "@/lib/sessions/timezone";
// The tutor side already named these three modes and settled their semantics
// (hybrid, online-plus-home). A second spelling of the same three strings is
// how the two directions of matching start to disagree.
import type { TeachingMode } from "@/lib/tutor/request-matching";

export type { TeachingMode };

/* ----------------------------------------------------------------- inputs */

/**
 * One of the tutor's recurring weekly slots, as stored.
 *
 * `timezone` travels with the slot rather than being assumed, because
 * `TutorAvailability.timezone` is a real column with a real default and a
 * tutor abroad is not a hypothetical. `startTime`/`endTime` are the schema's
 * `"HH:MM"` strings, read in **that slot's** zone.
 */
export type AvailabilitySlot = {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  mode?: string | null;
  isActive?: boolean;
  effectiveFrom?: Date | string | null;
  effectiveTo?: Date | string | null;
};

/**
 * A tutor, as the student directory sees them.
 *
 * Flat on purpose: the shape of the Prisma `include` is the loader's business,
 * and a filter that walks `tutor.locations[].city.slug` is a filter that
 * cannot be given a fixture in one line.
 *
 * `hourlyRate` is a string because Prisma returns `Decimal`. It is converted
 * once, with `.toString()`, at the loader boundary, and nothing in this file
 * parses it — comparisons go through `Prisma.Decimal`.
 */
export type FilterableTutor = {
  tutorId: string;
  slug: string;
  displayName: string;
  /** `Tutor.avatarUrl`. Display only; optional so fixtures need not invent one. */
  photoUrl?: string | null;
  /** `TutorCurriculum.curriculum` — "IB" | "IGCSE" | "BOTH". */
  curricula: readonly string[];
  /** `TutorSubject.subjectSlug`. */
  subjectSlugs: readonly string[];
  /** `TutorSubject.level`. Often empty in practice; see "unknown never matches". */
  grades: readonly string[];
  /** Derived from `TutorLocation`'s three `*TutoringAvailable` booleans. */
  modes: readonly TeachingMode[];
  citySlugs: readonly string[];
  areaSlugs: readonly string[];
  /** `TutorProfile.languages`. */
  languages: readonly string[];
  /** `Tutor.hourlyRate.toString()`, or null when the tutor has not published one. */
  hourlyRate: string | null;
  currency: string;
  availability: readonly AvailabilitySlot[];

  /* Comparison columns. Not filtered on — read by `shortlistCompare`. */
  rating: number | null;
  reviewCount: number;
  experienceYears: number | null;
  verified: boolean;
  headline: string | null;
  /** `TutorProfile.education`, stored one qualification per line. */
  education: string | null;
  successRate: string | null;
  responseTime: string | null;
  availabilityText: string | null;
};

/** A window the student says they are free, in **the student's own** timezone. */
export type AvailabilityWindow = {
  /** 0 = Sunday, matching `Date.getUTCDay()` and `TutorAvailability.dayOfWeek`. */
  dayOfWeek: number;
  /** `"HH:MM"`. Omit both ends to mean "any time that day". */
  startTime?: string;
  endTime?: string;
};

/**
 * The availability filter.
 *
 * `timeZone` is required, and there is no default. A default would have to be
 * a literal zone name, and the one that would get typed here is
 * `"Asia/Kolkata"` — which silently shows every overseas student the wrong
 * hours. The surface passes
 * `Intl.DateTimeFormat().resolvedOptions().timeZone`; a server caller passes
 * the zone it stored for that student.
 */
export type AvailabilityFilter = {
  timeZone: string;
  windows: readonly AvailabilityWindow[];
};

/** Any facet may be a single value or a list. Empty, in either form, means "no opinion". */
export type OneOrMany = string | readonly string[] | null | undefined;

export type TutorFilters = {
  curriculum?: OneOrMany;
  /** Subject **slugs**, matching `TutorSubject.subjectSlug`. */
  subject?: OneOrMany;
  grade?: OneOrMany;
  mode?: TeachingMode | readonly TeachingMode[] | null;
  city?: OneOrMany;
  area?: OneOrMany;
  language?: OneOrMany;
  /** Inclusive. Decimal strings — never floats. */
  budgetMin?: string | null;
  budgetMax?: string | null;
  availability?: AvailabilityFilter | null;
};

/** Which facets actually narrowed the list. */
export type AppliedFilters = {
  curriculum: string[];
  subject: string[];
  grade: string[];
  mode: TeachingMode[];
  city: string[];
  area: string[];
  language: string[];
  budgetMin: string | null;
  budgetMax: string | null;
  availability: AvailabilityFilter | null;
};

export type TutorFilterResult = {
  /** Matching tutors, in the order they arrived. */
  tutors: FilterableTutor[];
  /**
   * Nothing matched. §S3's invite state — "Request a different tutor" — not a
   * blank grid. A separate flag rather than `tutors.length === 0` at every
   * call site, so the three surfaces that render this cannot each decide
   * differently what empty means.
   */
  invite: boolean;
  /**
   * What was asked for, normalised.
   *
   * `Lead` has `subject`, `curriculum`, `city` and `language` columns, which is
   * exactly this set: when the student clicks "request a different tutor", the
   * lead that reaches the demand console carries the search that failed rather
   * than an empty row somebody has to ring them about.
   */
  applied: AppliedFilters;
};

/* ------------------------------------------------------------ normalising */

/** Case and whitespace differ between the admin forms, the public ones and seed data. */
const norm = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

/**
 * A facet to a list of non-empty normalised values.
 *
 * The filter for whether a facet is active lives here and nowhere else: if the
 * result is empty the facet is skipped entirely. That is what makes `""`,
 * `[]`, `[""]`, `["  "]`, `null` and `undefined` all mean the same thing.
 */
function facet(value: OneOrMany): string[] {
  const raw = value == null ? [] : typeof value === "string" ? [value] : value;
  const seen = new Set<string>();
  for (const entry of raw) {
    const cleaned = norm(entry);
    if (cleaned) seen.add(cleaned);
  }
  return [...seen];
}

/** `true` when any of `have` is in `want`. `want` is already known non-empty. */
const overlaps = (have: readonly string[], want: readonly string[]): boolean =>
  have.some((entry) => want.includes(norm(entry)));

/**
 * `BOTH` on either side matches anything.
 *
 * It is a real value of the `Curriculum` enum meaning "I teach both", so plain
 * equality would hide every IB tutor who also teaches IGCSE from an IB search
 * — the broadest tutors on the platform being the least findable.
 */
function curriculumMatches(have: readonly string[], want: readonly string[]): boolean {
  return have.some((entry) => {
    const mine = norm(entry);
    return mine === "both" || want.includes(mine) || want.includes("both");
  });
}

/**
 * Mode, and the geography that comes with it.
 *
 * Mirrors `modeMatches` in `src/lib/tutor/request-matching.ts` deliberately:
 * hybrid is satisfied by a tutor who offers hybrid, and also by one who offers
 * online and home separately, because that is the same person describing
 * themselves two ways.
 *
 * City is **not** folded in here. On the tutor side the request carries exactly
 * one mode and one city so they decide together; here the student may tick
 * "online" and still type a city because they want somebody in their timezone,
 * and collapsing the two would make "online + Gurgaon" return nothing.
 */
function modeMatches(have: readonly TeachingMode[], want: readonly string[]): boolean {
  const mine = have.map(norm);
  const offers = (mode: string) => mine.includes(mode);
  return want.some((mode) =>
    mode === "hybrid" ? offers("hybrid") || (offers("online") && offers("home")) : offers(mode),
  );
}

/* --------------------------------------------------------------- the time */

const DAY_MINUTES = 1440;
const WEEK_MINUTES = 7 * DAY_MINUTES;

/** `"HH:MM"` to minutes past midnight, or null when it is not a time at all. */
export function parseClock(value: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  // 24:00 is rejected along with 25:00. A slot that ends at "24:00" is a data
  // entry choice nobody made on purpose, and guessing it means midnight would
  // silently invent an hour of availability.
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * A zone's offset from UTC, in minutes, at a given instant — or null.
 *
 * The arithmetic is `offsetMinutes` from `src/lib/sessions/timezone.ts`, which
 * already does the DST-aware part and is the module the tutor timetable and
 * the admin calendar use. One implementation of "what is this zone's offset"
 * is the whole point; two would be free to disagree about a clock change.
 *
 * The one thing added here is the null. `offsetMinutes` runs its zone through
 * `safeZone`, which falls back to `Asia/Kolkata` — right for a timetable that
 * must render something, wrong for a filter, where it would silently treat a
 * tutor whose `TutorAvailability.timezone` has a typo as if they were in
 * India and then show a student in Riyadh hours that do not exist. So the zone
 * is validated first, and an unusable one drops that one slot rather than
 * guessing at it or emptying the whole directory.
 */
export function zoneOffsetMinutes(at: Date, timeZone: string): number | null {
  if (!isValidTimeZone(timeZone)) return null;
  return offsetMinutes(at, timeZone);
}

/**
 * An instant on, or just after, `now` falling on `dayOfWeek`.
 *
 * The offset comparison needs a concrete date to ask `Intl` about, and the
 * date that matters is the one the slot will next actually happen on. Anchoring
 * at `now` instead would read a search run on the Saturday before a clock
 * change against the wrong offset for the Monday it is about.
 */
function anchorFor(now: Date, dayOfWeek: number): Date {
  const delta = (((dayOfWeek - now.getUTCDay()) % 7) + 7) % 7;
  return new Date(now.getTime() + delta * 86_400_000);
}

/** Half-open overlap: a slot that ends exactly when the window opens is not a meeting. */
const intervalsOverlap = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean =>
  aStart < bEnd && aEnd > bStart;

const asDate = (value: Date | string | null | undefined): Date | null => {
  if (value == null) return null;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
};

/**
 * Does this slot apply at `now`?
 *
 * Both endpoints are **inclusive**. `effectiveTo` is the day a term ends, and
 * treating it exclusively would switch a Friday slot off on Friday morning.
 */
function slotApplies(slot: AvailabilitySlot, now: number): boolean {
  if (slot.isActive === false) return false;
  const from = asDate(slot.effectiveFrom);
  if (from && now < from.getTime()) return false;
  const to = asDate(slot.effectiveTo);
  if (to && now > to.getTime()) return false;
  return true;
}

/**
 * The slot, as week-minutes **in the viewer's zone**.
 *
 * Returns the pair `[start, end)` where `end` may exceed a week: shifting a
 * Sunday evening slot east rolls it past the week boundary, and clamping it
 * there would lose the half that matters. The caller tests the wrapped copy
 * too. Null means the slot is unusable — a malformed clock, an unknown zone,
 * or an end at or before its start (which includes the midnight-crossing case).
 */
function slotWeekMinutes(
  slot: AvailabilitySlot,
  viewerZone: string,
  now: Date,
): readonly [number, number] | null {
  const startMin = parseClock(slot.startTime);
  const endMin = parseClock(slot.endTime);
  if (startMin === null || endMin === null) return null;
  // ponytail: a slot stored as 23:00–01:00 is dropped rather than split in two.
  // Honest loss (the tutor is not offered for that window) beats inventing a
  // negative-length one. Split it here if real rows ever cross midnight.
  if (endMin <= startMin) return null;
  if (!Number.isInteger(slot.dayOfWeek) || slot.dayOfWeek < 0 || slot.dayOfWeek > 6) return null;

  const anchor = anchorFor(now, slot.dayOfWeek);
  const viewerOffset = zoneOffsetMinutes(anchor, viewerZone);
  const slotOffset = zoneOffsetMinutes(anchor, slot.timezone);
  if (viewerOffset === null || slotOffset === null) return null;

  const shift = viewerOffset - slotOffset;
  const rawStart = slot.dayOfWeek * DAY_MINUTES + startMin + shift;
  const start = ((rawStart % WEEK_MINUTES) + WEEK_MINUTES) % WEEK_MINUTES;
  return [start, start + (endMin - startMin)];
}

/** Week-minute bounds of a wanted window. An absent clock means the whole day. */
function windowWeekMinutes(window: AvailabilityWindow): readonly [number, number] | null {
  if (!Number.isInteger(window.dayOfWeek) || window.dayOfWeek < 0 || window.dayOfWeek > 6) {
    return null;
  }
  const base = window.dayOfWeek * DAY_MINUTES;
  const hasClock = window.startTime != null || window.endTime != null;
  if (!hasClock) return [base, base + DAY_MINUTES];

  const start = window.startTime == null ? 0 : parseClock(window.startTime);
  const end = window.endTime == null ? DAY_MINUTES : parseClock(window.endTime);
  if (start === null || end === null || end <= start) return null;
  return [base + start, base + end];
}

/**
 * Can this tutor meet the student in any of the wanted windows?
 *
 * Exported because §S3's "Book a demo — pick from real `TutorAvailability`"
 * needs the same answer for one tutor that the filter needs for all of them,
 * and two implementations of "is this tutor free then" is how a student books
 * a slot the tutor does not have.
 */
export function matchesAvailability(
  tutor: Pick<FilterableTutor, "availability">,
  filter: AvailabilityFilter,
  now: number | Date,
): boolean {
  const at = now instanceof Date ? now : new Date(now);
  const stamp = at.getTime();
  const wanted = filter.windows
    .map(windowWeekMinutes)
    .filter((entry): entry is readonly [number, number] => entry !== null);
  // Every window was malformed, which is not the same as "no opinion": the
  // student did ask. Nothing can satisfy an unsatisfiable request.
  if (wanted.length === 0) return false;

  return tutor.availability.some((slot) => {
    if (!slotApplies(slot, stamp)) return false;
    const span = slotWeekMinutes(slot, filter.timeZone, at);
    if (!span) return false;
    const [start, end] = span;
    return wanted.some(
      ([wantStart, wantEnd]) =>
        intervalsOverlap(start, end, wantStart, wantEnd) ||
        // The copy a week earlier, for a slot the zone shift pushed over the
        // Saturday/Sunday boundary.
        intervalsOverlap(start - WEEK_MINUTES, end - WEEK_MINUTES, wantStart, wantEnd),
    );
  });
}

/* ----------------------------------------------------------------- budget */

/** A decimal string to a Decimal, or null when it is not an amount. Never a float. */
function amount(value: string | null | undefined) {
  if (value == null || !value.trim()) return null;
  try {
    return toMoney(value);
  } catch (error) {
    // `toMoney` is the money layer's only door and it refuses rather than
    // coercing. A tutor with a corrupt rate is excluded, not priced at NaN.
    if (error instanceof MoneyError) return null;
    throw error;
  }
}

/**
 * Is the tutor's rate inside the budget?
 *
 * Both bounds inclusive — a student who types 2000 as their maximum means a
 * tutor charging exactly 2000 is affordable, and the alternative is a tutor
 * hidden by a rounding convention nobody told them about.
 *
 * An unpublished rate fails. This is the module's one rule applied to the one
 * facet where breaking it costs money: see the header.
 */
function budgetMatches(
  rate: string | null,
  min: string | null,
  max: string | null,
): boolean {
  const theirs = amount(rate);
  if (!theirs) return false;
  const floor = amount(min);
  const ceiling = amount(max);
  if (floor && theirs.lessThan(floor)) return false;
  if (ceiling && theirs.greaterThan(ceiling)) return false;
  return true;
}

/* ----------------------------------------------------------------- filter */

/**
 * Narrow the directory.
 *
 * Facets **intersect**: a tutor must satisfy every active one. Not union — a
 * student who ticks "IB" and "Physics" is asking for an IB physics tutor, and
 * a list that also contains every IGCSE chemistry tutor is not a filtered
 * list, it is a longer one.
 *
 * Input order is preserved. The loader orders by whatever the directory ranks
 * by; re-sorting here would quietly override it, and a filter that reshuffles
 * the page every time a checkbox moves is one nobody can read.
 */
export function filterTutors(
  tutors: readonly FilterableTutor[],
  filters: TutorFilters,
  now: number | Date,
): TutorFilterResult {
  const applied: AppliedFilters = {
    curriculum: facet(filters.curriculum),
    subject: facet(filters.subject),
    grade: facet(filters.grade),
    mode: facet(filters.mode) as TeachingMode[],
    city: facet(filters.city),
    area: facet(filters.area),
    language: facet(filters.language),
    budgetMin: filters.budgetMin?.trim() || null,
    budgetMax: filters.budgetMax?.trim() || null,
    availability:
      filters.availability && filters.availability.windows.length > 0
        ? filters.availability
        : null,
  };

  const matched = tutors.filter((tutor) => {
    if (applied.curriculum.length && !curriculumMatches(tutor.curricula, applied.curriculum)) {
      return false;
    }
    if (applied.subject.length && !overlaps(tutor.subjectSlugs, applied.subject)) return false;
    if (applied.grade.length && !overlaps(tutor.grades, applied.grade)) return false;
    if (applied.mode.length && !modeMatches(tutor.modes, applied.mode)) return false;
    if (applied.city.length && !overlaps(tutor.citySlugs, applied.city)) return false;
    if (applied.area.length && !overlaps(tutor.areaSlugs, applied.area)) return false;
    if (applied.language.length && !overlaps(tutor.languages, applied.language)) return false;
    if (
      (applied.budgetMin || applied.budgetMax) &&
      !budgetMatches(tutor.hourlyRate, applied.budgetMin, applied.budgetMax)
    ) {
      return false;
    }
    if (applied.availability && !matchesAvailability(tutor, applied.availability, now)) {
      return false;
    }
    return true;
  });

  return { tutors: matched, invite: matched.length === 0, applied };
}

/* ------------------------------------------------------------- comparison */

export type CompareCell = {
  tutorId: string;
  /** Null when the tutor has not told us. The surface renders "Not stated", never a guess. */
  value: string | null;
};

export type CompareRow = {
  /** Stable identifier — the surface keys rows and picks icons off this, not off the label. */
  key: string;
  label: string;
  cells: CompareCell[];
};

export type ShortlistComparison = {
  /** The shortlisted tutors that were found, in the order the student added them. */
  tutors: FilterableTutor[];
  /**
   * Ids asked for that are not in `tutors`.
   *
   * Surfaced, not swallowed: a shortlist lives in a URL and is shareable to a
   * parent (§S3), so by the time the parent opens it a tutor may have been
   * unpublished. Three columns silently rendering as two is the kind of thing
   * the parent notices and nobody can explain.
   */
  missingIds: string[];
  rows: CompareRow[];
};

/** One qualification per line in the column; a run-on sentence otherwise. */
const oneLine = (value: string | null): string | null => {
  const joined = (value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" · ");
  return joined || null;
};

/**
 * The comparison columns.
 *
 * Deliberately the same eight as `src/components/tutor-compare/ComparisonView.tsx`
 * so the existing component can render these rows — §S3 says reuse it, not
 * rebuild it. Each reader returns null rather than a placeholder, because
 * "Not stated" is a decision for the surface and `"N/A"` baked in here would
 * be indistinguishable from a tutor who really wrote "N/A".
 */
const COMPARE_ROWS: ReadonlyArray<{
  key: string;
  label: string;
  read: (tutor: FilterableTutor) => string | null;
}> = [
  {
    key: "expertise",
    label: "Expertise",
    read: (tutor) => (tutor.subjectSlugs.length ? tutor.subjectSlugs.join(", ") : null),
  },
  { key: "education", label: "Education", read: (tutor) => oneLine(tutor.education) },
  {
    key: "experience",
    label: "Experience",
    read: (tutor) =>
      // Years is an Int, so 0 is a real answer ("first year") and must not be
      // falsy-checked into "not stated".
      tutor.experienceYears == null
        ? null
        : `${tutor.experienceYears} ${tutor.experienceYears === 1 ? "year" : "years"}`,
  },
  {
    key: "feedback",
    label: "Parent feedback",
    read: (tutor) => {
      // No reviews is a fact, and a known one — `reviewCount` is non-null.
      // Printing a rating with nothing behind it is the fabrication to avoid.
      if (tutor.reviewCount === 0 || tutor.rating == null) return "No reviews yet";
      return `${tutor.rating.toFixed(1)} from ${tutor.reviewCount} ${
        tutor.reviewCount === 1 ? "review" : "reviews"
      }`;
    },
  },
  { key: "success", label: "Success", read: (tutor) => tutor.successRate?.trim() || null },
  { key: "response", label: "Response", read: (tutor) => tutor.responseTime?.trim() || null },
  {
    key: "availability",
    label: "Availability",
    read: (tutor) => tutor.availabilityText?.trim() || null,
  },
  {
    key: "rate",
    label: "Hourly rate",
    read: (tutor) => {
      if (!tutor.hourlyRate?.trim()) return null;
      try {
        return `${formatMoney(tutor.hourlyRate, tutor.currency)} / hour`;
      } catch {
        // A rate the money layer refuses is shown as unstated. A tutor with one
        // bad row must not take the comparison table down with them.
        return null;
      }
    },
  },
];

/**
 * The shortlist, as comparison rows.
 *
 * Column order follows `ids` — the order the student added them — not the
 * order of `tutors`, which is whatever the directory was sorted by. A
 * comparison that re-orders itself between two visits is a comparison the
 * student has to re-read from scratch.
 *
 * A duplicated id yields one column: a shortlist is a set, and a tutor
 * compared against themselves is a wasted column.
 */
export function shortlistCompare(
  tutors: readonly FilterableTutor[],
  ids: readonly string[],
): ShortlistComparison {
  const byId = new Map(tutors.map((tutor) => [tutor.tutorId, tutor]));
  const picked: FilterableTutor[] = [];
  const missingIds: string[] = [];
  const seen = new Set<string>();

  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const tutor = byId.get(id);
    if (tutor) picked.push(tutor);
    else missingIds.push(id);
  }

  return {
    tutors: picked,
    missingIds,
    rows: COMPARE_ROWS.map(({ key, label, read }) => ({
      key,
      label,
      cells: picked.map((tutor) => ({ tutorId: tutor.tutorId, value: read(tutor) })),
    })),
  };
}

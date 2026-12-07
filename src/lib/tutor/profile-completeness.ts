/**
 * How complete a tutor's profile is, field by field.
 *
 * Pure. No Prisma, no `server-only` — the caller reads the nine tables and
 * hands the shape in.
 *
 * Two things this has to get right, and one it deliberately refuses to do.
 *
 * **It has to move per field.** A track that only moves on save, or only in
 * quarters, teaches the tutor nothing about what to do next. Each field carries
 * its own weight and its own one-line hint, so the bar advancing is always
 * attributable to the thing they just typed.
 *
 * **It has to be the same number everywhere.** The editor, the dashboard
 * standing panel and the admin quality score all read this. Two percentages
 * for one profile is a support ticket.
 *
 * **It refuses to judge the rate.** Whether the hourly rate is present is a
 * completeness question; whether it is a sensible number is a money question,
 * and money is `Decimal` only (`src/lib/money/decimal.ts`). So the rate arrives
 * here as the string a Decimal column gives up, is tested for presence, and is
 * never parsed, compared or summed. No `parseFloat` lives in this file for the
 * same reason there is none in the ledger.
 */

/** The ten fields the track measures, across the nine profile tables. */
export const PROFILE_FIELDS = [
  "subjects",
  "curricula",
  "locations",
  "modes",
  "languages",
  "rates",
  "experience",
  "education",
  "intro",
  "assets",
] as const;

export type ProfileField = (typeof PROFILE_FIELDS)[number];

/**
 * What each field is worth, out of 100.
 *
 * Weighted, not equal, because the fields are not equally useful to a parent
 * choosing a tutor. Subjects and curricula are how a tutor is found at all;
 * a second language is a nice-to-have. Equal weights would let somebody reach
 * the publish threshold on five optional fields while naming no subject.
 *
 * Exported so the threshold conversation can happen in a settings screen
 * rather than in this file. Must sum to 100 — `weightsProblem()` checks it and
 * a test asserts it.
 */
export const FIELD_WEIGHTS: Record<ProfileField, number> = {
  subjects: 18,
  curricula: 12,
  locations: 8,
  modes: 10,
  languages: 5,
  rates: 12,
  experience: 8,
  education: 8,
  intro: 14,
  assets: 5,
};

/**
 * The published threshold.
 *
 * A profile below this is not good enough to put in front of a parent — it
 * reads as abandoned, and an abandoned-looking profile costs the tutor the
 * enquiry and costs us the placement.
 */
export const PUBLISH_THRESHOLD = 70;

/**
 * Fields that must be present whatever the percentage says.
 *
 * The threshold alone is not enough: weights can be reached by any route, and
 * a profile with no subject cannot be matched to a single request no matter
 * how good the introduction is. These are the ones with no substitute.
 */
export const REQUIRED_TO_PUBLISH: readonly ProfileField[] = [
  "subjects",
  "curricula",
  "modes",
  "rates",
  "intro",
];

/**
 * An introduction shorter than this is not an introduction.
 *
 * Roughly two sentences. The failure it prevents is "I teach maths." sitting on
 * a public page and scoring the same as a real paragraph.
 */
export const MIN_INTRO_CHARS = 120;

/**
 * A snapshot of the profile tables, already read.
 *
 * Counts and values, not rows: the point is that this module cannot reach the
 * database and cannot be made to.
 */
export type ProfileSnapshot = {
  /** TutorSubject. `level` null means the tutor named a subject but not the level. */
  subjects: ReadonlyArray<{ name: string; level?: string | null }>;
  /** TutorCurriculum — "IB", "IGCSE", "BOTH". */
  curricula: readonly string[];
  /** TutorLocation rows that are active. */
  locationCount: number;
  /** online | home | hybrid, from the location rows' booleans. */
  modes: readonly string[];
  /** TutorProfile.languages. */
  languages: readonly string[];
  /**
   * `Tutor.hourlyRate`, as a string — `row.hourlyRate?.toString() ?? null`.
   *
   * A string and not a number on purpose. See the note at the top: the value is
   * tested for presence and never for size.
   */
  hourlyRate: string | null;
  /** Tutor.experienceYears. 0 is a real answer and counts as answered. */
  experienceYears: number | null;
  /** TutorProfile.education. */
  education: string | null;
  /** Tutor.bio or Tutor.about — whichever the editor writes. */
  intro: string | null;
  /** TutorAsset rows. The profile photo is one of these. */
  assetCount: number;
};

export type FieldVerdict = {
  field: ProfileField;
  label: string;
  done: boolean;
  weight: number;
  /** Points actually earned. Partial on `subjects`, all-or-nothing elsewhere. */
  earned: number;
  /** What to do about it, in the second person. Null when the field is done. */
  hint: string | null;
};

export type CompletenessVerdict = {
  /** 0–100, rounded to a whole number. The only percentage any surface shows. */
  percent: number;
  fields: FieldVerdict[];
  /** Not done, in declaration order — the order the editor lists them in. */
  missing: ProfileField[];
  /** Missing AND required. These are what the publish button is waiting on. */
  blocking: ProfileField[];
  canPublish: boolean;
  /** One sentence for under the bar. */
  summary: string;
};

export const FIELD_LABELS: Record<ProfileField, string> = {
  subjects: "Subjects and levels",
  curricula: "Curricula",
  locations: "Where you teach",
  modes: "How you teach",
  languages: "Languages",
  rates: "Your rate",
  experience: "Years of experience",
  education: "Education",
  intro: "Introduction",
  assets: "Photos",
};

const FIELD_HINTS: Record<ProfileField, string> = {
  subjects: "Add at least one subject, and the level you teach it at.",
  curricula: "Say which curricula you teach — IB, IGCSE or both.",
  locations: "Add a city, and the areas you can reach.",
  modes: "Choose online, at the student's home, or both.",
  languages: "Add the languages you can teach in.",
  rates: "Set your hourly rate so families know what to expect.",
  experience: "Add how many years you have been teaching.",
  education: "Add your degree and where you studied.",
  intro: `Write a short introduction — ${MIN_INTRO_CHARS} characters or more.`,
  assets: "Add a profile photo.",
};

const filled = (value: string | null | undefined) => typeof value === "string" && value.trim().length > 0;

/**
 * Subjects, scored in two halves.
 *
 * Naming a subject is most of the value; naming the level is the rest. Half
 * credit for subjects without levels is what makes the track move twice for one
 * field — a tutor who adds "Maths" sees the bar rise, and sees it rise again
 * when they say "HL". All-or-nothing here would make the single heaviest field
 * feel like it does nothing until it suddenly does everything.
 */
function scoreSubjects(subjects: ProfileSnapshot["subjects"]): { earned: number; done: boolean } {
  const named = subjects.filter((s) => filled(s.name));
  if (named.length === 0) return { earned: 0, done: false };
  const levelled = named.filter((s) => filled(s.level));
  const weight = FIELD_WEIGHTS.subjects;
  if (levelled.length === named.length) return { earned: weight, done: true };
  return { earned: Math.round(weight / 2), done: false };
}

export function assessProfile(snapshot: ProfileSnapshot): CompletenessVerdict {
  const subjects = scoreSubjects(snapshot.subjects);

  const done: Record<ProfileField, boolean> = {
    subjects: subjects.done,
    curricula: snapshot.curricula.some(filled),
    locations: snapshot.locationCount > 0,
    modes: snapshot.modes.some(filled),
    languages: snapshot.languages.some(filled),
    // Presence only. Never parsed, never compared — see the header.
    rates: filled(snapshot.hourlyRate),
    // `0` is a real answer from somebody in their first year, so the test is
    // "did they answer", not "is it truthy". `!snapshot.experienceYears` would
    // have silently refused to let a new tutor complete this field.
    experience: snapshot.experienceYears !== null && snapshot.experienceYears !== undefined,
    education: filled(snapshot.education),
    intro: (snapshot.intro?.trim().length ?? 0) >= MIN_INTRO_CHARS,
    assets: snapshot.assetCount > 0,
  };

  const fields: FieldVerdict[] = PROFILE_FIELDS.map((field) => {
    const weight = FIELD_WEIGHTS[field];
    const isDone = done[field];
    const earned = field === "subjects" ? subjects.earned : isDone ? weight : 0;
    return {
      field,
      label: FIELD_LABELS[field],
      done: isDone,
      weight,
      earned,
      hint: isDone ? null : FIELD_HINTS[field],
    };
  });

  const percent = Math.min(100, Math.round(fields.reduce((total, f) => total + f.earned, 0)));
  const missing = fields.filter((f) => !f.done).map((f) => f.field);
  const blocking = missing.filter((field) => REQUIRED_TO_PUBLISH.includes(field));
  const canPublish = percent >= PUBLISH_THRESHOLD && blocking.length === 0;

  return {
    percent,
    fields,
    missing,
    blocking,
    canPublish,
    summary: summarise(percent, blocking, canPublish),
  };
}

function summarise(percent: number, blocking: ProfileField[], canPublish: boolean): string {
  if (canPublish) return `Your profile is ${percent}% complete and ready for families to see.`;
  if (blocking.length > 0) {
    const names = blocking.map((field) => FIELD_LABELS[field].toLowerCase());
    return `${percent}% complete. You cannot publish until you add ${names.join(", ")}.`;
  }
  return `${percent}% complete. You need ${PUBLISH_THRESHOLD}% to publish — keep going.`;
}

/**
 * Are the weights usable?
 *
 * Validated rather than trusted because they are meant to be tunable, and
 * weights that do not sum to 100 produce a percentage that can never reach 100
 * — a tutor who has filled in everything would be told they are at 94% and
 * would have nothing left to do about it.
 */
export function weightsProblem(weights: Record<ProfileField, number> = FIELD_WEIGHTS): string | null {
  let total = 0;
  for (const field of PROFILE_FIELDS) {
    const weight = weights[field];
    if (!Number.isFinite(weight) || weight < 0) return `The weight for ${field} must be zero or more.`;
    total += weight;
  }
  return total === 100 ? null : `The field weights must add up to 100. They add up to ${total}.`;
}

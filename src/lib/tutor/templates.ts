/**
 * Lesson plan templates — teacherplan.md §7 Phase T3.
 *
 * > *"Lesson plan templates — save a plan, reuse it across students, share it
 * > to a class."*
 *
 * §3 is the reason this is free rather than paywalled: NXtutors sells the same
 * capability inside TutorTwin at ₹3,999/month. *"A tutor who writes notes
 * produces a student who sees progress and renews; charging for that is
 * charging for the thing that makes the business work."*
 *
 * ## Pure on purpose
 *
 * Nothing here touches Prisma or React. The DB reads live in
 * `src/app/(dashboard)/tutor/_lib/t3-templates-data.ts` behind the
 * not-migrated gate, so these rules can be tested without a database and
 * without the live production connection this repo's `DATABASE_URL` points at.
 */

/** What a tutor saved. Mirrors `LessonTemplate`, minus the bookkeeping columns. */
export type LessonTemplate = {
  id: string;
  name: string;
  subject: string | null;
  topics: string;
  homework: string | null;
  /**
   * The tutor's working notes ON THE PLAN — how to pitch it, what students get
   * wrong. **Never student-visible.** See `applyTemplate`.
   */
  notes: string | null;
  durationMinutes: number | null;
  usageCount: number;
  lastUsedAt: Date | null;
};

/** The two fields a template actually fills in on a lesson note. */
export type TemplateApplication = {
  topics: string;
  homework: string;
};

export const MAX_TEMPLATE_NAME = 80;
export const MAX_TEMPLATE_BODY = 4_000;

/**
 * Fill a lesson note from a template.
 *
 * ## The one rule this function exists to enforce
 *
 * `template.notes` is **not** copied. It is the tutor's private coaching note
 * about the plan — "they always mix up the sign here", "do not let them use a
 * calculator for part a" — and `LessonNote.topicsCovered` and
 * `LessonNote.homework` are both read by the parent report. Copying it would
 * put a tutor's candid teaching strategy in front of a family, for every
 * lesson taught from that plan, silently.
 *
 * It is omitted by construction rather than deleted afterwards: this returns a
 * new object built from two named fields, so a column added to
 * `LessonTemplate` later cannot leak by being spread in. A `{...template}`
 * followed by `delete` is the version of this that eventually leaks.
 *
 * ## Appending, not replacing
 *
 * A tutor who applies a template halfway through writing a note has already
 * typed something. Replacing it would discard their work with no undo, so the
 * template's text is appended to what is there and separated by a blank line.
 */
export function applyTemplate(
  template: Pick<LessonTemplate, "topics" | "homework">,
  existing: Partial<TemplateApplication> = {},
): TemplateApplication {
  const join = (current: string | undefined, incoming: string | null | undefined): string => {
    const a = (current ?? "").trim();
    const b = (incoming ?? "").trim();
    if (!a) return b;
    if (!b) return a;
    // Already applied once — applying the same plan twice should not duplicate
    // it, which is easy to do by double-clicking the button.
    if (a.includes(b)) return a;
    return `${a}\n\n${b}`;
  };

  return {
    topics: join(existing.topics, template.topics),
    homework: join(existing.homework, template.homework),
  };
}

/**
 * Whether this plan fits the class it is being dropped into.
 *
 * Returns null when it fits or when either side is unknown — an absent
 * duration is not a warning, and warning on "we do not know" trains people to
 * ignore warnings.
 *
 * The tolerance is 10 minutes rather than exact: a 60-minute plan in a
 * 55-minute class is the same lesson, and a warning there is noise.
 */
export function durationWarning(
  template: Pick<LessonTemplate, "durationMinutes">,
  sessionMinutes: number | null | undefined,
): string | null {
  const planned = template.durationMinutes;
  if (!planned || !sessionMinutes) return null;
  if (Math.abs(planned - sessionMinutes) <= 10) return null;

  return planned > sessionMinutes
    ? `This plan is built for ${planned} minutes and this class is ${sessionMinutes}. You will not get through all of it.`
    : `This plan is built for ${planned} minutes and this class is ${sessionMinutes}. You will have time left over.`;
}

/**
 * The picker's order: what they actually teach, first.
 *
 * Most-recently-used before never-used, then by how often. Alphabetical would
 * bury the four plans a tutor teaches weekly under the twenty they wrote once
 * — and the picker is opened mid-lesson, where scrolling is the cost.
 *
 * Ties break on name so the order is stable between renders. Without that the
 * list reshuffles under the pointer whenever two plans have the same count,
 * which is how somebody clicks the wrong one.
 */
export function orderTemplates(templates: readonly LessonTemplate[]): LessonTemplate[] {
  return [...templates].sort((a, b) => {
    const aUsed = a.lastUsedAt?.getTime() ?? 0;
    const bUsed = b.lastUsedAt?.getTime() ?? 0;
    if (aUsed !== bUsed) return bUsed - aUsed;
    if (a.usageCount !== b.usageCount) return b.usageCount - a.usageCount;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Narrow a list to what is worth offering for this class.
 *
 * Subject match is a *preference*, not a filter: a tutor teaching Physics may
 * legitimately reach for a plan filed under Maths, and a picker that hides it
 * looks broken. Matching plans sort first, everything else stays reachable.
 */
export function forSubject(
  templates: readonly LessonTemplate[],
  subject: string | null | undefined,
): LessonTemplate[] {
  const ordered = orderTemplates(templates);
  if (!subject) return ordered;

  const wanted = subject.trim().toLowerCase();
  const matches = ordered.filter((t) => (t.subject ?? "").trim().toLowerCase() === wanted);
  const rest = ordered.filter((t) => (t.subject ?? "").trim().toLowerCase() !== wanted);
  return [...matches, ...rest];
}

export type TemplateDraft = {
  name: string;
  subject: string | null;
  topics: string;
  homework: string | null;
  notes: string | null;
  durationMinutes: number | null;
};

/**
 * Validate what the tutor typed, in their words.
 *
 * Returns the problems, empty when it is fine. Messages name the field and say
 * what to do — "Required" on a form tells somebody they are wrong without
 * telling them what would be right.
 */
export function validateTemplate(draft: Partial<TemplateDraft>): string[] {
  const problems: string[] = [];

  const name = (draft.name ?? "").trim();
  if (!name) problems.push("Give the plan a name you will recognise in a hurry.");
  else if (name.length > MAX_TEMPLATE_NAME)
    problems.push(`The name is ${name.length} characters — keep it under ${MAX_TEMPLATE_NAME}.`);

  const topics = (draft.topics ?? "").trim();
  if (!topics) problems.push("Write what the lesson covers. That is the part you reuse.");
  else if (topics.length > MAX_TEMPLATE_BODY)
    problems.push(`What it covers is ${topics.length} characters — keep it under ${MAX_TEMPLATE_BODY}.`);

  if ((draft.homework ?? "").length > MAX_TEMPLATE_BODY)
    problems.push(`The homework is longer than ${MAX_TEMPLATE_BODY} characters.`);
  if ((draft.notes ?? "").length > MAX_TEMPLATE_BODY)
    problems.push(`Your notes are longer than ${MAX_TEMPLATE_BODY} characters.`);

  const minutes = draft.durationMinutes;
  if (minutes != null && (!Number.isInteger(minutes) || minutes < 5 || minutes > 480))
    problems.push("Length should be a whole number of minutes between 5 and 480.");

  return problems;
}

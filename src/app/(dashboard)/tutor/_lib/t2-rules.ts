/**
 * T2 work supply — the parts that are pure.
 *
 * Deliberately WITHOUT `import "server-only"`, and with no Prisma import, so
 * vitest can load it in node. `t2-data.ts` (the loaders) and `t2-actions.ts`
 * (the writes) are the server-only halves and both import from here.
 *
 * Nothing in this file reads a clock, a cookie or a database. The matching and
 * proposal rules themselves live in `@/lib/tutor/request-matching` and
 * `@/lib/tutor/proposal-state` and are NOT reimplemented here — this file only
 * adapts database rows into the shapes those modules already take, plus the
 * three decisions that are genuinely T2's own: whether a failure is a missing
 * migration, whether a demo answer is sendable, and whether a tutor has enough
 * on file to apply for a role in one click.
 */

import type { MatchableTutor, TeachingMode } from "@/lib/tutor/request-matching";

/**
 * What every T2 server action returns.
 *
 * `{ ok }` or `{ error }`, and nothing throws — the same contract the admin
 * console settled on: a thrown server action reaches the browser as an opaque
 * digest, so the tutor who just tapped "Decline" would not know whether the
 * class is still on.
 *
 * It lives here rather than in `t2-actions.ts` because a `"use server"` file
 * may export only async functions; a type exported from one breaks the build.
 */
export type T2Result = { ok: true; message: string } | { ok: false; error: string };

/* ────────────────────────────────────────────────────────────────────────────
 * Is this failure "the migration has not run"?
 * ──────────────────────────────────────────────────────────────────────────── */

/** `null` means the failure is something else and must not be swallowed. */
export type SchemaGap = "table" | "column" | null;

/** Prisma P2021 and the raw Postgres 42P01 it wraps. */
const TABLE_CODES: ReadonlySet<string> = new Set(["P2021", "42P01"]);
/** Prisma P2022 and the raw Postgres 42703 it wraps. */
const COLUMN_CODES: ReadonlySet<string> = new Set(["P2022", "42703"]);

/**
 * Classify a Prisma failure BY CODE. Never by message text.
 *
 * Message text is localised, reworded between Prisma minors, and differs
 * between a typed query and a raw one — matching on it is a guard that stops
 * working silently, which is the worst kind.
 *
 * `cause` AND `meta` are both walked, because a `$queryRaw` against a missing
 * table does not arrive as P2021: it arrives as P2010 with the Postgres code
 * tucked inside `meta`. `seen` is not an optimisation — a Prisma error whose
 * `cause` is itself would otherwise recurse until the stack goes.
 *
 * Returns null for anything else, so a genuine bug still throws rather than
 * rendering as "not switched on yet".
 */
export function missingSchema(error: unknown): SchemaGap {
  const seen = new Set<unknown>();

  const walk = (node: unknown): SchemaGap => {
    if (!node || typeof node !== "object" || seen.has(node)) return null;
    seen.add(node);

    const record = node as { code?: unknown; meta?: unknown; cause?: unknown };

    if (typeof record.code === "string") {
      if (TABLE_CODES.has(record.code)) return "table";
      if (COLUMN_CODES.has(record.code)) return "column";
    }

    return walk(record.cause) ?? walk(record.meta);
  };

  return walk(error);
}

/* ────────────────────────────────────────────────────────────────────────────
 * Database rows → the shape `matchOpenRequests` takes
 * ──────────────────────────────────────────────────────────────────────────── */

export type TutorRows = {
  tutorId: string;
  verified: boolean;
  /** `Tutor.status` and `Tutor.approved`: listed means "active" and approved. */
  status: string;
  approved: boolean;
  /**
   * `Tutor.acceptingStudents`. Null when the T1/T2 migration has not run, which
   * is NOT the same as false: a tutor whose duty column does not exist yet is
   * on duty, because that column defaults to true the moment it appears.
   * Treating "unknown" as "full" would empty every feed on an un-migrated box.
   */
  acceptingStudents: boolean | null;
  subjects: ReadonlyArray<{ subjectSlug: string; curriculum: string | null }>;
  curriculums: ReadonlyArray<{ curriculum: string }>;
  locations: ReadonlyArray<{
    citySlug: string;
    onlineTutoringAvailable: boolean;
    homeTutoringAvailable: boolean;
    hybridTutoringAvailable: boolean;
  }>;
};

/**
 * Adapt the profile tables into one `MatchableTutor`.
 *
 * Curricula come from BOTH `TutorCurriculum` and `TutorSubject`, because a
 * tutor who filled in subjects and skipped the curriculum table still teaches
 * the curriculum each subject is tagged with, and dropping it would hide every
 * request from them.
 *
 * A tutor with no `TutorLocation` row at all is treated as teaching online.
 * Online needs no geography, the column's own default is
 * `onlineTutoringAvailable = true`, and the alternative — no modes, therefore
 * no matches ever — is an empty feed with no explanation. In-person is still
 * impossible for them, which is correct: there is no city to reach.
 */
export function matchableTutor(rows: TutorRows): MatchableTutor {
  const modes = new Set<TeachingMode>();
  for (const location of rows.locations) {
    if (location.onlineTutoringAvailable) modes.add("online");
    if (location.homeTutoringAvailable) modes.add("home");
    if (location.hybridTutoringAvailable) modes.add("hybrid");
  }
  if (rows.locations.length === 0) modes.add("online");

  const curricula = new Set<string>();
  for (const row of rows.curriculums) if (row.curriculum) curricula.add(row.curriculum);
  for (const row of rows.subjects) if (row.curriculum) curricula.add(row.curriculum);

  return {
    tutorId: rows.tutorId,
    verified: rows.verified,
    listed: rows.status === "active" && rows.approved,
    // See the field comment: unknown means on duty.
    acceptingStudents: rows.acceptingStudents ?? true,
    subjectSlugs: [...new Set(rows.subjects.map((s) => s.subjectSlug).filter(Boolean))],
    curricula: [...curricula],
    citySlugs: [...new Set(rows.locations.map((l) => l.citySlug).filter(Boolean))],
    modes: [...modes],
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Answering a demo request
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * The shortest reason worth storing — matching `admin/_lib/demo-actions.ts`.
 *
 * Real reasons are short: "ill", "exam", "fees". A longer floor teaches people
 * to type "aaaaaaaa", which is worse than a short true reason.
 */
export const MIN_DECLINE_REASON = 3;

export type DemoAnswer =
  | { kind: "accept" }
  | { kind: "decline"; reason: string }
  | { kind: "propose"; at: Date };

/**
 * One sentence or null, so the control shows the real complaint.
 *
 * Every message is written out in full: the bundled Zod renders "Invalid
 * input" for any rule without one, and a form that says "Invalid input" three
 * times tells a tutor nothing.
 *
 * `now` is a parameter. Reading the clock in here would make the server's
 * answer and a test's answer differ by whenever the test happens to run.
 */
export function demoAnswerProblem(answer: DemoAnswer, now: number): string | null {
  if (answer.kind === "decline") {
    const reason = answer.reason.trim();
    if (reason.length < MIN_DECLINE_REASON) {
      return "Say why in a few words — the family sees it, and it is what stops them booking you again for the same clash.";
    }
    return null;
  }

  if (answer.kind === "propose") {
    const at = answer.at.getTime();
    if (!Number.isFinite(at)) return "That is not a real date and time. Pick it again.";
    if (at <= now) return "Pick a time in the future.";
    return null;
  }

  return null;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Applying for a listed role in one click
 * ──────────────────────────────────────────────────────────────────────────── */

export type ApplicantProfile = {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  experienceYears: number | null;
  headline: string | null;
  resumeUrl: string | null;
};

/**
 * What is still missing before "Apply" can be one click.
 *
 * Returned as sentences the tutor can act on rather than field names, and
 * checked BEFORE the button is pressed so the page can say what to fix instead
 * of failing after the tap. Only the three columns `JobApplication` requires
 * are blocking; a missing phone or city is a worse application, not an
 * impossible one.
 */
export function applicationGaps(profile: ApplicantProfile): string[] {
  const gaps: string[] = [];
  if (!profile.firstName?.trim()) gaps.push("your first name");
  if (!profile.lastName?.trim()) gaps.push("your last name");
  if (!profile.email?.trim()) gaps.push("your email address");
  return gaps;
}

export type JobRef = { id: string; title: string; slug: string };

/**
 * The `JobApplication` row, built from what the tutor already told us.
 *
 * This is the whole point of T2's job board: an existing tutor re-typing their
 * name, email and experience into a public form — the dead per-role form the
 * plan calls out — is the reason those 60 roles collect nothing.
 *
 * `answersJson` records where it came from and which tutor it was, so the
 * admin desk can open the existing profile instead of treating a known tutor
 * as a cold applicant.
 */
export function applicationFrom(
  profile: ApplicantProfile,
  job: JobRef,
  tutorId: string,
): {
  jobId: string;
  jobTitleSnapshot: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  currentLocation: string | null;
  experienceYears: number | null;
  resumeUrl: string | null;
  coverLetter: string | null;
  answersJson: { source: "tutor-dashboard"; tutorId: string; jobSlug: string };
  consentAccepted: true;
} {
  return {
    jobId: job.id,
    jobTitleSnapshot: job.title,
    firstName: (profile.firstName ?? "").trim(),
    lastName: (profile.lastName ?? "").trim(),
    email: (profile.email ?? "").trim(),
    phone: profile.phone?.trim() || null,
    currentLocation: profile.city?.trim() || null,
    experienceYears: profile.experienceYears,
    resumeUrl: profile.resumeUrl,
    coverLetter: profile.headline?.trim() || null,
    answersJson: { source: "tutor-dashboard", tutorId, jobSlug: job.slug },
    consentAccepted: true,
  };
}

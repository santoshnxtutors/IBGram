/**
 * The paid 7-day trial's share of a course. A trial (a bundle with
 * `details.trial`) opens a whole course for a week, so without a ceiling one
 * learner could screenshot or scrape the bank out in that week. These limits
 * bound what a trial may open; the server enforces them (trial-gate.ts), the
 * screen only reports them.
 *
 * Pure on purpose (no database, no "server-only"): the importer's validator,
 * the browser and the tests read it too.
 */

export const TRIAL_LIMIT_KEYS = ["maxQuestions", "perTopic", "perDay", "maxSolutions", "mocks", "p3", "setsPerHour"] as const;
export type TrialLimitKey = (typeof TRIAL_LIMIT_KEYS)[number];
export type TrialLimits = Record<TrialLimitKey, number>;

/**
 * Owner-approved starting values (24 Dec 2026). Any of them can be changed per trial product,
 * without code, in `details.trial.limits`: `{ "maxQuestions": 200, "mocks": 2 }`.
 */
export const TRIAL_DEFAULTS: TrialLimits = {
  /** Distinct questions opened over the whole trial. */
  maxQuestions: 150,
  /** Distinct questions opened in any one topic. */
  perTopic: 5,
  /** Distinct questions opened in one India day (IST). */
  perDay: 40,
  /**
   * Questions whose worked solution was opened. Under "try first, then see" (reveal.ts) one counts only when a
   * full worked solution is opened ("Show worked solution", "Show full solution", give-up), never for mark-scheme
   * lines; with `details.reveal.enabled: false`, every checked question counts, as before.
   */
  maxSolutions: 60,
  /** Mock papers the trial may open: the student picks which. */
  mocks: 1,
  /** Paper 3 investigations (DP HL). */
  p3: 2,
  /** Calls that send a set of questions, per hour (everyone else: 120). */
  setsPerHour: 30,
};

const BOUNDS: Record<TrialLimitKey, [number, number]> = {
  maxQuestions: [0, 10_000],
  perTopic: [0, 1_000],
  perDay: [0, 10_000],
  maxSolutions: [0, 10_000],
  mocks: [0, 100],
  p3: [0, 1_000],
  setsPerHour: [1, 120],
};

const isLimitKey = (key: string): key is TrialLimitKey => (TRIAL_LIMIT_KEYS as readonly string[]).includes(key);

/** Errors in `details.trial.limits`, for the importer and the admin editor. */
export function trialLimitErrors(limits: unknown): string[] {
  if (limits === undefined) return [];
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
    return [`details.trial.limits is an object of whole numbers: { ${TRIAL_LIMIT_KEYS.join(", ")} }`];
  }
  const errors: string[] = [];
  for (const [key, value] of Object.entries(limits)) {
    if (!isLimitKey(key)) {
      errors.push(`details.trial.limits.${key} is not a trial limit (${TRIAL_LIMIT_KEYS.join(", ")})`);
      continue;
    }
    const [min, max] = BOUNDS[key];
    if (!(Number.isInteger(value) && (value as number) >= min && (value as number) <= max)) {
      errors.push(`details.trial.limits.${key} is a whole number from ${min} to ${max}`);
    }
  }
  return errors;
}

/** The limits a trial product runs with: its own overrides where valid, else the defaults. */
export function trialLimitsOf(trial: { limits?: Partial<TrialLimits> | null } | null | undefined): TrialLimits {
  const out: TrialLimits = { ...TRIAL_DEFAULTS };
  const raw = trial?.limits;
  if (!raw || typeof raw !== "object") return out;
  for (const key of TRIAL_LIMIT_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    const [min, max] = BOUNDS[key];
    if (Number.isInteger(value) && (value as number) >= min && (value as number) <= max) out[key] = value as number;
  }
  return out;
}

/* ── The message ─────────────────────────────────────────────────────── */

const FULL_OPENING = "Your 7-day trial has opened its share of this course.";

/** What a learner reads when the trial's share is used up. `$35` is the trial's own price. */
export function trialFullMessage(priceUsd = 35): string {
  const price = Number.isInteger(priceUsd) ? String(priceUsd) : priceUsd.toFixed(2);
  return `${FULL_OPENING} Unlock the full course: your $${price} counts towards it.`;
}

/** Is this error the trial's "share used up" message? The screen adds the link to the course's choices. */
export function isTrialFull(text: string | null | undefined): boolean {
  return !!text && text.startsWith(FULL_OPENING);
}

/** Where a learner sees the ways to unlock the course: its public page, which lists every choice. */
export const trialChoicesHref = (slug: string) => `/resources/${slug}/`;

/* ── Usage ───────────────────────────────────────────────────────────── */

/**
 * What one learner's trial has opened, kept as JSON on the learner's ResProgress row for the trial
 * product (no new table). `q`: question id -> topic, India day opened, and whether it is a Paper 3
 * investigation. `s`: question ids whose solutions were shown. `m`: mock paper keys opened.
 */
export type TrialUsage = {
  q: Record<string, { t: string; d: string; p?: 1 }>;
  s: string[];
  m: string[];
};

export const emptyUsage = (): TrialUsage => ({ q: {}, s: [], m: [] });

/** A stored state, read defensively: anything unreadable counts as nothing opened. */
export function readUsage(state: unknown): TrialUsage {
  const raw = (state && typeof state === "object" ? state : {}) as Partial<TrialUsage>;
  const q: TrialUsage["q"] = {};
  if (raw.q && typeof raw.q === "object") {
    for (const [id, row] of Object.entries(raw.q)) {
      if (row && typeof row === "object" && typeof row.t === "string" && typeof row.d === "string") q[id] = row.p ? { t: row.t, d: row.d, p: 1 } : { t: row.t, d: row.d };
    }
  }
  const list = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === "string"))] : []);
  return { q, s: list(raw.s), m: list(raw.m) };
}

const IST_MS = 330 * 60_000;

/** The India (IST, UTC+5:30) calendar day of a moment, "YYYY-MM-DD": the per-day limit resets at IST midnight. */
export function istDay(at: Date): string {
  return new Date(at.getTime() + IST_MS).toISOString().slice(0, 10);
}

export type Candidate = { id: string; topic: string | null; p3: boolean };

/**
 * Which of these questions the trial may serve, in order of preference. A question already opened
 * is always served again (re-opening costs nothing). A new one is admitted while every limit it
 * touches has room: the whole trial, today, and its topic (Paper 3 investigations count against
 * `p3` instead of their topic). Returns the usage to store when anything new was admitted.
 */
export function admitQuestions(
  usage: TrialUsage,
  limits: TrialLimits,
  candidates: Candidate[],
  now: Date,
): { allowed: Set<string>; added: string[]; blocked: boolean; next: TrialUsage } {
  const day = istDay(now);
  const q = { ...usage.q };
  const entries = Object.values(q);
  let total = entries.length;
  let today = entries.filter((row) => row.d === day).length;
  let p3 = entries.filter((row) => row.p).length;
  const perTopic = new Map<string, number>();
  for (const row of entries) if (!row.p) perTopic.set(row.t, (perTopic.get(row.t) ?? 0) + 1);

  const allowed = new Set<string>();
  const added: string[] = [];
  let blocked = false;
  for (const c of candidates) {
    if (allowed.has(c.id)) continue;
    if (q[c.id]) {
      allowed.add(c.id);
      continue;
    }
    const topic = c.topic ?? "";
    const room =
      total < limits.maxQuestions &&
      today < limits.perDay &&
      (c.p3 ? p3 < limits.p3 : (perTopic.get(topic) ?? 0) < limits.perTopic);
    if (!room) {
      blocked = true;
      continue;
    }
    q[c.id] = c.p3 ? { t: topic, d: day, p: 1 } : { t: topic, d: day };
    total += 1;
    today += 1;
    if (c.p3) p3 += 1;
    else perTopic.set(topic, (perTopic.get(topic) ?? 0) + 1);
    allowed.add(c.id);
    added.push(c.id);
  }
  return { allowed, added, blocked, next: { ...usage, q } };
}

/** Which of these questions' solutions may be shown: those shown before, then new ones while `maxSolutions` has room. */
export function admitSolutions(
  usage: TrialUsage,
  limits: TrialLimits,
  ids: string[],
): { allowed: Set<string>; added: string[]; blocked: boolean; next: TrialUsage } {
  const shown = new Set(usage.s);
  const allowed = new Set<string>();
  const added: string[] = [];
  let blocked = false;
  for (const id of ids) {
    if (shown.has(id)) {
      allowed.add(id);
      continue;
    }
    if (shown.size >= limits.maxSolutions) {
      blocked = true;
      continue;
    }
    shown.add(id);
    allowed.add(id);
    added.push(id);
  }
  return { allowed, added, blocked, next: { ...usage, s: [...shown] } };
}

/** May the trial open this mock paper? One already opened always may (a resumed or re-read sitting). */
export function admitMock(usage: TrialUsage, limits: TrialLimits, key: string): { ok: boolean; added: boolean; next: TrialUsage } {
  if (usage.m.includes(key)) return { ok: true, added: false, next: usage };
  if (usage.m.length >= limits.mocks) return { ok: false, added: false, next: usage };
  return { ok: true, added: true, next: { ...usage, m: [...usage.m, key] } };
}

/**
 * New questions in the order a trial should take them: one of each difficulty in turn, easiest
 * first, so a topic's five are a spread rather than the five easiest. Ties keep their order.
 */
export function spreadByDifficulty<T extends { difficulty: number }>(items: T[]): T[] {
  const levels = new Map<number, T[]>();
  for (const item of items) levels.set(item.difficulty, [...(levels.get(item.difficulty) ?? []), item]);
  const queues = [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const out: T[] = [];
  while (out.length < items.length) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next) out.push(next);
    }
  }
  return out;
}

export type TrialSummary = {
  limits: TrialLimits;
  questions: number;
  today: number;
  solutions: number;
  mocks: number;
  p3: number;
  /** Any of questions, solutions or mocks at 80% of its cap or more. */
  near: boolean;
};

export function summariseUsage(usage: TrialUsage, limits: TrialLimits, now: Date): TrialSummary {
  const day = istDay(now);
  const rows = Object.values(usage.q);
  const questions = rows.length;
  const solutions = usage.s.length;
  const mocks = usage.m.length;
  const nearOf = (used: number, cap: number) => cap > 0 && used >= cap * 0.8;
  return {
    limits,
    questions,
    today: rows.filter((row) => row.d === day).length,
    solutions,
    mocks,
    p3: rows.filter((row) => row.p).length,
    near: nearOf(questions, limits.maxQuestions) || nearOf(solutions, limits.maxSolutions) || (limits.mocks > 0 && mocks >= limits.mocks),
  };
}

/* ── Who the limits apply to ─────────────────────────────────────────── */

/** Tutors and staff (no account type) are never limited; learners are. */
export function limitedAccount(user: { accountType: string | null }): boolean {
  return user.accountType !== null && user.accountType !== "tutor";
}

/**
 * What paid access opens, as (year, tier) pairs: `standard` lists the years whose Standard (SL)
 * content is paid for, `extended` the years whose Extended (HL) content is. Extended includes
 * Standard, so its years are in both. Kept as pairs, not as "years" and "tier" summed separately:
 * HL year 1 and SL year 2 paid do not make HL year 2 paid.
 */
export type PaidCover = { standard: number[]; extended: number[] };

/**
 * Is this learner's access to a suite only a trial's? Each held sibling of the suite's pool lists
 * the grant scopes that open it. Any grant that is not a trial (the course bought, an exam pass, a
 * licence seat, the Family Pass, the retired "all" pass) is paid access. When paid access alone
 * opens everything the trial does, there is no limit (null). Otherwise the limits apply to what
 * only the trial opens, and `paid` says what is not limited (SL bought, HL on trial).
 */
export function decideTrial(
  siblings: { years: number[]; tier: "standard" | "extended"; scopes: string[] }[],
  trialSlugs: ReadonlySet<string>,
  open: { years: number[]; extended: boolean },
): { trialSlug: string; paid: PaidCover } | null {
  const slugOf = (scope: string) => (scope.startsWith("product:") ? scope.slice(8) : null);
  const isTrial = (scope: string) => {
    const slug = slugOf(scope);
    return slug !== null && trialSlugs.has(slug);
  };
  const standard = new Set<number>();
  const extended = new Set<number>();
  let trialSlug: string | null = null;
  for (const sibling of siblings) {
    if (sibling.scopes.some((scope) => !isTrial(scope))) {
      for (const y of sibling.years) {
        standard.add(y);
        if (sibling.tier === "extended") extended.add(y);
      }
    }
    const trial = sibling.scopes.find(isTrial);
    if (trial && !trialSlug) trialSlug = slugOf(trial);
  }
  if (!trialSlug) return null;
  const covers = open.years.every((y) => (open.extended ? extended : standard).has(y));
  if (covers) return null;
  const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
  return { trialSlug, paid: { standard: sorted(standard), extended: sorted(extended) } };
}

/** Does paid access (not the trial) already open this question or mock? Then it costs the trial nothing. */
export function coveredByPaid(item: { year: number | null | undefined; extended: boolean }, paid: PaidCover): boolean {
  const years = item.extended ? paid.extended : paid.standard;
  // A question for both years opens with either.
  return item.year == null ? years.length > 0 : years.includes(item.year);
}

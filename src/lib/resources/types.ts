/**
 * IBGram Resources: the shapes shared by the server, the importer and the
 * browser. Pure on purpose (no database, no "server-only"), so a client
 * component can import the public types from here.
 *
 * The rule this file exists for: a `Part` carries its answer, worked solution
 * and mark scheme, and a `PublicPart` does not. `toPublicQuestion` is the only
 * way one becomes the other, and nothing reaches a browser before marking
 * except through it.
 */

/** How long access lasts, in words: "1 year", "2 years", "6 months", "45 days". */
export function accessLabel(days: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (days > 0 && days % 365 === 0) return plural(days / 365, "year");
  const months = Math.round(days / 30.4);
  if (months >= 1 && Math.abs(days - months * 30.4) < 3) return plural(months, "month");
  return plural(days, "day");
}

/**
 * Whether a product counts once in what the pass is worth bought one by one. Not the pass, not a
 * bundle (its courses are counted already) and not a year or Standard slice of a course
 * (details.pool), which the course opens anyway: counting those showed a false "you save" line.
 */
export const standsAlone = (item: { kind: string; details: { pool?: string } }) =>
  item.kind !== "pass" && item.kind !== "bundle" && !item.details.pool;

export const RESOURCE_KINDS = ["mock", "practice", "bank", "toolkit", "planner", "pass", "suite", "bundle"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** "bank": a suite's browsable question bank, checked one question at a time. */
export const QUESTION_MODES = ["paper", "ladder", "mastery", "puzzle", "bank"] as const;
export type QuestionMode = (typeof QUESTION_MODES)[number];

/** The six ways to meet one idea, in the order a student climbs them. */
export const ANGLES = [
  { key: "know", name: "Know it", criterion: "A" },
  { key: "do", name: "Do it", criterion: "A" },
  { key: "reverse", name: "Reverse it", criterion: "B" },
  { key: "error", name: "Spot the error", criterion: "C" },
  { key: "explain", name: "Explain it", criterion: "C" },
  { key: "use", name: "Use it", criterion: "D" },
] as const;
export type AngleKey = (typeof ANGLES)[number]["key"];

/** DP: the assessment objective each angle trains, where MYP uses the criterion on ANGLES. */
export const DP_ANGLE_OBJECTIVE: Record<AngleKey, string> = {
  know: "AO1",
  do: "AO1",
  reverse: "AO2",
  error: "AO3",
  explain: "AO3",
  use: "AO2",
};

/** DP assessment objectives (the DP maths guide's AO1–AO6), used where MYP uses criteria A–D. */
export const DP_OBJECTIVES: Record<string, string> = {
  AO1: "Knowledge and understanding",
  AO2: "Problem solving",
  AO3: "Communication and interpretation",
  AO4: "Technology",
  AO5: "Reasoning",
  AO6: "Inquiry approaches",
};

/**
 * What a DP question asks the student to do, so a student can filter by it and
 * a gap report can show what is thin. A question carries one to three.
 */
export const INTENTS = [
  { key: "recall", name: "Recall" },
  { key: "fluency", name: "Fluency" },
  { key: "connect", name: "Connect" },
  { key: "hence", name: "Hence chain" },
  { key: "show-that", name: "Show that" },
  { key: "model", name: "Model" },
  { key: "interpret", name: "Interpret" },
  { key: "technology", name: "Technology" },
  { key: "prove", name: "Prove" },
  { key: "trap", name: "Trap" },
  { key: "reverse", name: "Reverse" },
  { key: "explore", name: "Explore" },
] as const;
export type IntentKey = (typeof INTENTS)[number]["key"];

/** DP exam papers a question is written for. Paper 3 is HL only. */
export const PAPERS = ["P1", "P2", "P3"] as const;
export type PaperKey = (typeof PAPERS)[number];

/** DP products use difficulty 1–7 and AO1–AO6; every other programme keeps 1–5 and criteria A–E. */
export function isDp(programme: string | null | undefined): boolean {
  return /^\s*(?:IB\s*)?DP\b/i.test(programme ?? "");
}

export const MYP_CRITERIA: Record<string, string> = {
  A: "Knowing and understanding",
  B: "Investigating patterns",
  C: "Communicating",
  D: "Applying mathematics in real-life contexts",
};

/** The ladder: five rungs, the next opens at 80%. */
export const RUNGS = [
  { rung: 1, name: "One criterion, easier" },
  { rung: 2, name: "One criterion, harder" },
  { rung: 3, name: "Two criteria together" },
  { rung: 4, name: "Three criteria together" },
  { rung: 5, name: "Timed exam-style task" },
] as const;
/** DP: the same five rungs, named by assessment objective. */
export const DP_RUNGS = [
  { rung: 1, name: "One assessment objective, easier" },
  { rung: 2, name: "One assessment objective, harder" },
  { rung: 3, name: "Two assessment objectives together" },
  { rung: 4, name: "Three assessment objectives together" },
  { rung: 5, name: "Timed exam-style question" },
] as const;
export const UNLOCK_AT = 0.8;
export const RUNG5_MINUTES = 25;

export type PartKind = "num" | "mcq" | "expr" | "self" | "chem";

/** How the importer recomputes a numeric answer instead of trusting it. */
export type Check = { eval: string; x: number } | { zeros: string } | { values: string[] };

export type Part = {
  label: string;
  text: string;
  marks: number;
  kind: PartKind;
  criterion?: string | null;
  unit?: string | null;
  hint?: string | null;
  /** num: the expected values. */
  answer?: number[];
  /** num: compare in order (a coordinate pair), not as a set (roots). */
  ordered?: boolean;
  /** num: absolute tolerance. Default: exact for whole numbers, else 3 significant figures. */
  tolerance?: number;
  /** mcq. */
  options?: string[];
  correct?: number;
  /** expr: the expected expression in x. */
  expr?: string;
  form?: "factorised" | "expanded" | null;
  /**
   * expr: the key is an antiderivative. Any answer differing from it by a constant is right;
   * "+ C" is expected, and leaving it out costs one mark on a part worth 2 or more.
   */
  constant?: boolean;
  /** chem: the expected formula or equation, or several accepted ones ("2H2 + O2 -> 2H2O"). Charges with ^ or superscripts. */
  chem?: string | string[];
  /** chem: state symbols must be right too. */
  states?: boolean;
  /** "M1 Substitutes x = 3", "A1 −2". Codes carry the marks. */
  scheme?: string[];
  solution?: string;
  check?: Check | null;
  /** The answer as shown after Check, when the stored form reads badly ("$4 \pm \sqrt{5}$" not two decimals). */
  display?: string;
};

export type Question = {
  id: string;
  code: string;
  mode: QuestionMode;
  section: string | null;
  rung: number | null;
  angle: string | null;
  skill: string | null;
  criteria: string[];
  difficulty: number;
  calculator: boolean;
  stem: string;
  parts: Part[];
  steps: string[] | null;
  position: number;
  /** Suites only: topic path, skill path, mock paper and MYP year (null: both years). */
  topic?: string | null;
  skillPath?: string | null;
  mock?: string | null;
  year?: number | null;
  /** Past-paper pattern id (patterns.ts). */
  pattern?: string | null;
  /** DP only: the exam paper ("P1" | "P2" | "P3") and what the question asks (INTENTS keys). */
  paper?: string | null;
  intents?: string[];
  /** Suites: Extended-only (MYP) / HL-only (DP), by the question, its topic or its mock. */
  extended?: boolean;
};

/** What a browser may hold before marking. */
export type PublicPart = {
  label: string;
  text: string;
  marks: number;
  kind: PartKind;
  criterion: string | null;
  unit: string | null;
  hint: string | null;
  options: string[] | null;
};

export type PublicQuestion = Omit<Question, "parts" | "steps"> & {
  parts: PublicPart[];
  /** Puzzle tiles, shuffled, with ids that say nothing about the order. */
  tiles: { id: string; text: string }[] | null;
};

export function toPublicPart(part: Part): PublicPart {
  return {
    label: part.label,
    text: part.text,
    marks: part.marks,
    kind: part.kind,
    criterion: part.criterion ?? null,
    unit: part.unit ?? null,
    hint: part.hint ?? null,
    options: part.kind === "mcq" ? (part.options ?? []) : null,
  };
}

/**
 * Question as a browser may see it. Tiles come in shuffled by the caller's
 * `shuffle`, and their ids are opaque, so the order cannot be read off them.
 */
export function toPublicQuestion(
  q: Question,
  tile: (index: number) => string,
  shuffle: <T>(items: T[]) => T[],
): PublicQuestion {
  const { parts, steps, ...rest } = q;
  return {
    ...rest,
    parts: parts.map(toPublicPart),
    tiles: steps ? shuffle(steps.map((text, i) => ({ id: tile(i), text }))) : null,
  };
}

/* ── After marking ────────────────────────────────────────────────── */

export type SchemeItem = { code: string; marks: number; text: string };

export type PartResult = {
  label: string;
  kind: PartKind;
  criterion: string | null;
  got: number;
  max: number;
  /** Full marks without any self-ticks. */
  correct: boolean;
  given: string;
  /** "Equivalent, but not factorised." */
  note: string | null;
  /** The expected answer, in words or LaTeX, shown after Check. */
  expected: string | null;
  solution: string;
  scheme: SchemeItem[];
  /** Which scheme lines this student may tick for themselves. */
  claimable: boolean[];
};

export type QuestionResult = {
  id: string;
  code: string;
  got: number;
  max: number;
  parts: PartResult[];
};

/** questionId -> part label -> ticked scheme line indexes. */
export type Ticks = Record<string, Record<string, number[]>>;
/** questionId -> part label -> what the student typed or picked. */
export type Answers = Record<string, Record<string, string>>;

export type Tally = Record<string, { got: number; max: number }>;

/* ── Public catalogue ──────────────────────────────────────────────── */

export type ProductDetails = {
  /** Multi-login plans for this product: overrides the defaults in license-plans.ts, or switches a plan off. */
  licence?: import("./license-plans").PlanOverrides;
  minutes?: number;
  marks?: number;
  calculator?: boolean;
  sections?: { name: string; marks?: number; questions?: number; note?: string }[];
  areas?: { key: string; name: string }[];
  outline?: string[];
  highlights?: string[];
  teaser?: string;
  faqs?: { q: string; a: string }[];
  keywords?: string[];
  audience?: string;
  /** Suites: the MYP years this product opens, [4], [5] or [4, 5]. */
  years?: number[];
  /** Suites: the slug of the product that holds the questions, when this one only sells a year of it. */
  pool?: string;
  /** Suites selling a pool (MYP maths): "standard" opens everything but Extended-only topics, questions and mocks. */
  tier?: "standard";
  /**
   * The slugs of the products this one also opens (one purchase, one grant, many products). Bundles
   * list two or more; any other product may list some too: DP HL lists its SL, so HL includes SL.
   */
  includes?: string[];
  /**
   * Upgrade for the difference: a buyer holding a live grant on one of these slugs (bought directly,
   * not through a bundle or a seat) pays this price less what they paid for it, and the new access
   * ends when the held one would have. DP HL lists its SL. MYP Extended needs none (found by pool and tier).
   */
  upgradeFrom?: string[];
  /**
   * A fixed end date, "YYYY-MM-DD": a paid order opens it until the end of that day (India time),
   * whatever accessDays says, and it is off sale once the day has passed. The exam passes use it.
   */
  accessUntil?: string;
  /**
   * A paid trial of a course (`course` matches `choice.course`): one per buyer per course, refused server-side.
   * `limits` overrides any of the trial's caps (trial.ts TRIAL_DEFAULTS): `{ "maxQuestions": 200, "mocks": 2 }`.
   */
  trial?: { course: string; limits?: Partial<import("./trial").TrialLimits> };
  /**
   * "Try first, then see" in practice (reveal.ts REVEAL_DEFAULTS), on a suite or its pool (the suite's own wins):
   * `{ "retries": 1, "minSecondsPerMark": 15, "window": 30, "weakShare": 0.8, "cooldownSeconds": 20, "enabled": true }`.
   * `enabled: false` shows everything after Check, as before.
   */
  reveal?: Partial<import("./reveal").RevealSettings>;
  /** Credit at checkout: a PAID order of `slug` within `withinDays` of its payment takes what was paid off this price. Never on licences. */
  creditFrom?: { slug: string; withinDays: number }[];
  /**
   * An offer: until the end of `until` ("YYYY-MM-DD", India time) every price, credit and seat quote uses `priceUsd`.
   * With `from`, it starts by itself at the start of that day; without one it runs at once. `label` is what buyers read
   * ("New Year discount until 5 Jan 2027").
   */
  launch?: { priceUsd: number; until: string; from?: string; label?: string };
  /** The Family Pass: sold only as the Family plan (one parent, exactly two children's logins), never to one login. */
  family?: boolean;
  /**
   * One way to take a course (DP Maths AA, AI): every product with the same `course` is listed on
   * each one's page as a choice, in `option` order, and only the "full" one stands on the shelf,
   * under `name` ("IB Maths AA (SL + HL)") when given.
   */
  choice?: { course: string; option: ChoiceOption; name?: string };
};

/** The ways to take one DP course, in the order a course page lists them. */
export const CHOICE_OPTIONS = ["full", "sl", "exam", "exam-sl", "trial"] as const;
export type ChoiceOption = (typeof CHOICE_OPTIONS)[number];

export type CatalogueItem = {
  id: string;
  slug: string;
  kind: ResourceKind;
  programme: string;
  subject: string | null;
  level: string | null;
  code: string | null;
  title: string;
  summary: string;
  description: string;
  details: ProductDetails;
  priceInr: number;
  priceUsd: number;
  accessDays: number;
  position: number;
  seoTitle: string | null;
  metaDescription: string | null;
  /** ISO string: the catalogue passes through a JSON cache. */
  updatedAt: string;
  questionCount: number;
};

export const KIND_LABEL: Record<ResourceKind, string> = {
  mock: "Mock paper",
  practice: "Practice test",
  bank: "Question bank",
  toolkit: "Toolkit",
  planner: "Planner",
  pass: "All-access pass",
  suite: "Complete course",
  bundle: "Bundle",
};

/** The kind as a buyer should read it: the Family Pass, an exam pass and a trial are bundles underneath. */
export function kindLabelOf(item: { kind: string; details: ProductDetails }): string {
  if (item.details.family) return "Family pass";
  if (item.details.trial) return "7-day trial";
  if (item.details.accessUntil) return "Exam pass";
  return KIND_LABEL[item.kind as ResourceKind] ?? item.kind;
}

export function scopeFor(product: { kind: string; slug: string }): string {
  return product.kind === "pass" ? "all" : `product:${product.slug}`;
}

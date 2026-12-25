/**
 * "Try first, then see": when a student may see a part's mark scheme and worked
 * solution in practice (question bank, Paper 3 studio, ladder rungs, mastery
 * sets). Per PART, never per question:
 *
 *  1. Not attempted: not marked, nothing about it revealed; it stays open.
 *  2. Attempted, full marks: marks and mark-scheme lines; the worked solution
 *     is one click away ("Show worked solution").
 *  3. Attempted, not full marks, with a try left: "Not yet", the hint, and the
 *     box stays open for one more try (`retries`). The first try's marks count.
 *  4. Wrong on the last try, or "I'm stuck": the first mark-scheme line (the
 *     method step) and "Show full solution". Stuck before any try scores 0.
 *  5. Self-marked parts (show that, proof): the scheme opens once something is
 *     written, or the student says they did it on paper.
 *  6. Opening one part never opens another.
 *  7. Mastery sets: after hand-in the same rules; an unattempted part opens
 *     only through "I give up on this question".
 *
 * Fair use: every reveal that was not earned by a right answer is weighed
 * (blank or filler, the same text in every part, or checked faster than
 * `minSecondsPerMark` a mark after the question was served). When most of a
 * learner's last `window` reveals were weak, a reveal needs a real attempt and
 * a short cool-down. A normal student never meets it.
 *
 * Pure on purpose (no database, no "server-only"): the server decides with it,
 * the browser reads its types and words, and the tests drive it directly. The
 * state is JSON on the learner's ResProgress row for the course's pool product
 * (reveal-gate.ts), so there is no schema change. `details.reveal.enabled:
 * false` on the product switches all of this off: today's behaviour exactly.
 */

import type { PartKind } from "./types";

/* ── Settings ────────────────────────────────────────────────────────── */

export type RevealSettings = {
  /** Further tries after a first wrong one, before the method step shows. */
  retries: number;
  /** A check sooner than this many seconds per mark after the question was served is weak. */
  minSecondsPerMark: number;
  /** How many recent reveals are weighed. */
  window: number;
  /** The weak share of that window that turns fair-use mode on. */
  weakShare: number;
  /** In fair-use mode, the wait between reveals. */
  cooldownSeconds: number;
  /** false: every part shows everything after Check, as before this rule. */
  enabled: boolean;
};

export const REVEAL_DEFAULTS: RevealSettings = {
  retries: 1,
  minSecondsPerMark: 15,
  window: 30,
  weakShare: 0.8,
  cooldownSeconds: 20,
  enabled: true,
};

const NUMBERS: Record<Exclude<keyof RevealSettings, "enabled">, { min: number; max: number; whole: boolean }> = {
  retries: { min: 0, max: 5, whole: true },
  minSecondsPerMark: { min: 0, max: 300, whole: true },
  window: { min: 5, max: 200, whole: true },
  weakShare: { min: 0.1, max: 1, whole: false },
  cooldownSeconds: { min: 0, max: 600, whole: true },
};

const okNumber = (key: keyof typeof NUMBERS, value: unknown): value is number => {
  const rule = NUMBERS[key];
  return typeof value === "number" && Number.isFinite(value) && value >= rule.min && value <= rule.max && (!rule.whole || Number.isInteger(value));
};

/** Errors in `details.reveal`, for the importer's validator. */
export function revealSettingErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [`details.reveal is an object: { ${Object.keys(REVEAL_DEFAULTS).join(", ")} }`];
  const errors: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (key === "enabled") {
      if (typeof value !== "boolean") errors.push("details.reveal.enabled is true or false");
    } else if (key in NUMBERS) {
      const rule = NUMBERS[key as keyof typeof NUMBERS];
      if (!okNumber(key as keyof typeof NUMBERS, value)) errors.push(`details.reveal.${key} is ${rule.whole ? "a whole number" : "a number"} from ${rule.min} to ${rule.max}`);
    } else {
      errors.push(`details.reveal.${key} is not a reveal setting (${Object.keys(REVEAL_DEFAULTS).join(", ")})`);
    }
  }
  return errors;
}

/** The settings a product runs with: the defaults, then each layer's valid values in turn (the pool's, then the product's own). */
export function revealSettingsOf(...layers: unknown[]): RevealSettings {
  const out: RevealSettings = { ...REVEAL_DEFAULTS };
  for (const raw of layers) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const given = raw as Record<string, unknown>;
    if (typeof given.enabled === "boolean") out.enabled = given.enabled;
    for (const key of Object.keys(NUMBERS) as (keyof typeof NUMBERS)[]) if (okNumber(key, given[key])) out[key] = given[key];
  }
  return out;
}

/* ── Words ───────────────────────────────────────────────────────────── */

export const REVEAL_COPY = {
  notYet: "Not yet — try once more",
  stuck: "I'm stuck",
  worked: "Show worked solution",
  full: "Show full solution",
  paper: "I've done this on paper",
  giveUp: "I give up on this question",
  fairUse: "To keep solutions useful, please try each part before opening it.",
  checkHint: "Checking marks only the parts you answered.",
} as const;

export const coolDownMessage = (seconds: number) => `${REVEAL_COPY.fairUse} You can open the next one in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;

/* ── State ───────────────────────────────────────────────────────────── */

/** How a part was opened: c correct, w wrong on the last try ("second-try"), s stuck, g give-up, p self-marked (written or on paper). */
export type RouteCode = "c" | "w" | "s" | "g" | "p";
export type RevealRoute = "correct" | "second-try" | "stuck" | "give-up" | "self";
export const ROUTE_NAME: Record<RouteCode, RevealRoute> = { c: "correct", w: "second-try", s: "stuck", g: "give-up", p: "self" };

/** One part: tries used, the last answer checked (hashed), the marks that count (the first try's), how it opened, full solution opened. */
export type PartMemo = { t: number; h?: string; g?: number; r?: RouteCode; f?: 1 };
/**
 * One question: last touched (ms), its parts by label. `k` (bank only): 1 when the stored mark was
 * first written under this rule, so it may be filled in part by part; 0 when a mark was already
 * stored (before this rule, or after this memo was forgotten), which is then never touched.
 */
export type QuestionMemo = { a: number; p: Record<string, PartMemo>; k?: 0 | 1 };
/** A reveal, logged: when, question, part, route ("f": a full solution opened), weak. */
export type RevealLogRow = [number, string, string, RouteCode | "f", 0 | 1];

export type RevealState = {
  q: Record<string, QuestionMemo>;
  /** When each question was last served to this learner (ms). */
  sv: Record<string, number>;
  /** The last reveals: [ms, weak]. */
  w: [number, 0 | 1][];
  /** The last reveal or full solution opened (ms), for the cool-down. */
  lr: number;
  log: RevealLogRow[];
  /** Reveals ever, weak reveals ever. */
  n: number;
  nw: number;
  /** Fair-use mode: on now, since when, how many times it came on, reveals it held back. */
  fu: { on: 0 | 1; since: number; times: number; refused: number } | null;
  /** Ever in fair-use mode: the admin list finds the row by this. */
  flag?: true;
};

export const emptyRevealState = (): RevealState => ({ q: {}, sv: {}, w: [], lr: 0, log: [], n: 0, nw: 0, fu: null });

/** Ceilings that keep the row small: questions remembered, served times kept, log rows kept. */
export const KEEP = { questions: 600, served: 1000, servedMs: 24 * 3_600_000, refreshServedMs: 6 * 3_600_000, log: 200 } as const;

const num = (value: unknown, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const ROUTES = new Set<string>(["c", "w", "s", "g", "p"]);

/** A stored state, read defensively: anything unreadable counts as nothing tried. */
export function readRevealState(raw: unknown): RevealState {
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = emptyRevealState();
  if (given.q && typeof given.q === "object") {
    for (const [id, memo] of Object.entries(given.q as Record<string, unknown>)) {
      if (!memo || typeof memo !== "object") continue;
      const m = memo as { a?: unknown; p?: unknown };
      const parts: Record<string, PartMemo> = {};
      if (m.p && typeof m.p === "object") {
        for (const [label, part] of Object.entries(m.p as Record<string, unknown>)) {
          if (!part || typeof part !== "object") continue;
          const p = part as Record<string, unknown>;
          const clean: PartMemo = { t: Math.max(0, Math.floor(num(p.t))) };
          if (typeof p.h === "string") clean.h = p.h.slice(0, 16);
          if (typeof p.g === "number" && Number.isFinite(p.g)) clean.g = p.g;
          if (typeof p.r === "string" && ROUTES.has(p.r)) clean.r = p.r as RouteCode;
          if (p.f) clean.f = 1;
          parts[label] = clean;
        }
      }
      const k = (memo as { k?: unknown }).k;
      out.q[id] = k === 0 || k === 1 ? { a: num(m.a), p: parts, k } : { a: num(m.a), p: parts };
    }
  }
  if (given.sv && typeof given.sv === "object") {
    for (const [id, at] of Object.entries(given.sv as Record<string, unknown>)) if (typeof at === "number" && Number.isFinite(at)) out.sv[id] = at;
  }
  if (Array.isArray(given.w)) out.w = given.w.filter((row): row is [number, 0 | 1] => Array.isArray(row) && typeof row[0] === "number" && (row[1] === 0 || row[1] === 1));
  out.lr = num(given.lr);
  if (Array.isArray(given.log)) out.log = given.log.filter((row): row is RevealLogRow => Array.isArray(row) && row.length === 5 && typeof row[0] === "number");
  out.n = num(given.n);
  out.nw = num(given.nw);
  const fu = given.fu as Record<string, unknown> | null | undefined;
  if (fu && typeof fu === "object") out.fu = { on: fu.on === 1 ? 1 : 0, since: num(fu.since), times: num(fu.times), refused: num(fu.refused) };
  if (given.flag === true) out.flag = true;
  return out;
}

/**
 * A short, stable hash of an answer: the same answer checked again is not a new try. Spacing is
 * ignored, case is not: in Chemistry "Co" and "CO" are different answers.
 */
export function answerHash(text: string): string {
  const s = text.trim().replace(/\s+/g, " ");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/* ── Stages ──────────────────────────────────────────────────────────── */

/**
 * What a part shows. open: nothing tried. retry: "Not yet", a try left. held: tries used,
 * a reveal held back in fair-use mode (the box stays open). method: the method step and
 * "Show full solution". scheme: the mark-scheme lines and "Show worked solution". full: all.
 */
export type RevealStage = "open" | "retry" | "held" | "method" | "scheme" | "full";

export function stageOf(memo: PartMemo | undefined, settings: Pick<RevealSettings, "retries">): RevealStage {
  if (!memo) return "open";
  if (memo.r) {
    if (memo.f || memo.r === "g") return "full";
    return memo.r === "c" || memo.r === "p" ? "scheme" : "method";
  }
  if (memo.t === 0) return "open";
  return memo.t < 1 + settings.retries ? "retry" : "held";
}

export const isRevealed = (stage: RevealStage) => stage === "method" || stage === "scheme" || stage === "full";

/* ── Weak attempts ───────────────────────────────────────────────────── */

const FILLER =
  /^(?:idk|i ?d[o']?nt know|i do not know|dont know|don't know|dunno|no idea|not sure|pass|skip|none|nothing|nil|null|na|n\/a|test|testing|hello|hi|hey|ok|okay|yes|no|help|hint|answer|solution|show me|show|asdf\w*|qwer\w*|zxcv\w*|lol|hmm+|\?+|\.+|-+|_+|,+|!+)$/;

/** Blank, filler, a mashed key, or nothing like maths for its kind: no real attempt. A multiple-choice pick is never weak by content. */
export function weakContent(given: string, kind: PartKind): boolean {
  const text = given.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return true;
  if (kind === "mcq") return false;
  if (FILLER.test(text)) return true;
  if (/^(.)\1{3,}$/.test(text.replace(/\s/g, ""))) return true;
  if (kind === "self") return text.replace(/[^\p{L}\p{N}=+\-*/^()<>√π]/gu, "").length < 3;
  if (kind === "num") return !/\d|π|√|∞|pi|sqrt|inf|\be\b/.test(text);
  if (kind === "expr") return !/[\p{L}\p{N}π√]/u.test(text);
  if (kind === "chem") return !/\p{L}/u.test(text);
  return false;
}

/** Parts whose typed answers are all the same text (two or more in one question; `min` or more across a set). Picks are left out. */
export function sameEverywhere(parts: { key: string; kind: PartKind; given: string }[], min = 2): Set<string> {
  const typed = parts.filter((p) => p.kind !== "mcq" && p.given.trim());
  if (typed.length < min) return new Set();
  const first = answerHash(typed[0].given);
  return typed.every((p) => answerHash(p.given) === first) ? new Set(typed.map((p) => p.key)) : new Set();
}

/**
 * Checked too soon after the question was served: under `minSecondsPerMark` for each mark being
 * tried. No served time on record (a tab open for over a day) is not held against anyone.
 */
export function tooFast(servedAt: number | undefined, now: number, marks: number, settings: Pick<RevealSettings, "minSecondsPerMark">): boolean {
  if (!servedAt || settings.minSecondsPerMark <= 0 || marks <= 0) return false;
  return now - servedAt < settings.minSecondsPerMark * marks * 1000;
}

/* ── Fair use ────────────────────────────────────────────────────────── */

/** The fewest reveals weighed before fair use can come on: a new student's first few never count against them. */
export const minSample = (settings: Pick<RevealSettings, "window">) => Math.max(5, Math.ceil(settings.window / 3));

export function weakShareOf(state: Pick<RevealState, "w">): number {
  return state.w.length ? state.w.filter((row) => row[1] === 1).length / state.w.length : 0;
}

/** Most of the recent reveals were weak. */
export function fairUseOn(state: Pick<RevealState, "w">, settings: Pick<RevealSettings, "window" | "weakShare">): boolean {
  return state.w.length >= minSample(settings) && weakShareOf(state) >= settings.weakShare;
}

export type Refusal = { why: "weak" | "cooldown"; waitSeconds: number; message: string };

/** May an unearned reveal go ahead? Only in fair-use mode is anything held back: a weak attempt, or too soon after the last reveal. */
export function gateReveal(state: RevealState, settings: RevealSettings, now: number, weak: boolean): Refusal | null {
  if (!fairUseOn(state, settings)) return null;
  if (weak) return { why: "weak", waitSeconds: 0, message: REVEAL_COPY.fairUse };
  const wait = Math.ceil((state.lr + settings.cooldownSeconds * 1000 - now) / 1000);
  if (wait > 0) return { why: "cooldown", waitSeconds: wait, message: coolDownMessage(wait) };
  return null;
}

function noteRefusal(state: RevealState, now: number) {
  state.fu = state.fu ? { ...state.fu, refused: state.fu.refused + 1 } : { on: 1, since: now, times: 1, refused: 1 };
  state.flag = true;
}

function log(state: RevealState, row: RevealLogRow) {
  state.log.push(row);
  if (state.log.length > KEEP.log) state.log = state.log.slice(-KEEP.log);
}

/** A part opened: into the window and the log, and fair-use mode switched on or off by the new window. */
function record(state: RevealState, settings: RevealSettings, now: number, questionId: string, part: string, route: RouteCode, weak: boolean) {
  state.w.push([now, weak ? 1 : 0]);
  if (state.w.length > settings.window) state.w = state.w.slice(-settings.window);
  state.n += 1;
  if (weak) state.nw += 1;
  state.lr = now;
  log(state, [now, questionId, part, route, weak ? 1 : 0]);
  const on = fairUseOn(state, settings);
  if (on && state.fu?.on !== 1) {
    state.fu = { on: 1, since: now, times: (state.fu?.times ?? 0) + 1, refused: state.fu?.refused ?? 0 };
    state.flag = true;
  } else if (!on && state.fu?.on === 1) {
    state.fu = { ...state.fu, on: 0 };
  }
}

/* ── Moves ───────────────────────────────────────────────────────────── */

/** A part as marked just now: what was typed (or ticked "on paper"), its marks. */
export type MarkedPart = { label: string; kind: PartKind; marks: number; got: number; given: string; paper?: boolean };

export type RevealEvent = { questionId: string; part: string; route: RevealRoute | "full"; weak: boolean };

export type MoveResult = {
  state: RevealState;
  events: RevealEvent[];
  /** Something was held back in fair-use mode, and the calm words to show. */
  refused: Refusal | null;
  /** A part's counted marks were set by this move (its first try, or stuck before trying). */
  counted: boolean;
};

const clone = (state: RevealState): RevealState => JSON.parse(JSON.stringify(state)) as RevealState;

function memoOf(state: RevealState, questionId: string, now: number): QuestionMemo {
  const memo = (state.q[questionId] ??= { a: now, p: {} });
  memo.a = now;
  return memo;
}

/** Forget the oldest questions past the ceiling and served times past a day. */
export function prune(state: RevealState, now: number): RevealState {
  const ids = Object.keys(state.q);
  if (ids.length > KEEP.questions) {
    const keep = new Set(ids.sort((x, y) => state.q[y].a - state.q[x].a).slice(0, KEEP.questions));
    for (const id of ids) if (!keep.has(id)) delete state.q[id];
  }
  const served = Object.entries(state.sv).filter(([, at]) => now - at < KEEP.servedMs);
  served.sort((x, y) => y[1] - x[1]);
  state.sv = Object.fromEntries(served.slice(0, KEEP.served));
  return state;
}

/** Questions sent to the browser: their served time, kept from the first serve of the last few hours so a reload does not reset it. */
export function noteServed(before: RevealState, ids: string[], now: number): RevealState {
  const stale = ids.filter((id) => {
    const at = before.sv[id];
    return !at || now - at >= KEEP.refreshServedMs;
  });
  // Nothing new: the same object back, so nothing is written.
  if (stale.length === 0) return before;
  const state = clone(before);
  for (const id of stale) state.sv[id] = now;
  return prune(state, now);
}

/**
 * A Check (a bank question) or a hand-in (a set, question by question): each attempted part not yet
 * open uses a try, unless it is the same answer as last time. Right: open to the scheme. Wrong with a
 * try left: "Not yet". Wrong on the last try: the method step, unless fair use holds it back. A part
 * whose tries are used up (held back in fair use) is not marked again: a new real attempt opens the
 * method step whatever it says, so guessing cannot find the answer.
 *
 * Nothing to do returns `before` itself (the caller then writes nothing).
 *
 * `budgetMarks`: the marks the time check weighs (default: the marks tried in this question now);
 * a set passes all the marks it tried. `weakParts`: parts found weak across a whole set.
 */
export function check(
  before: RevealState,
  settings: RevealSettings,
  input: { questionId: string; parts: MarkedPart[]; now: number; budgetMarks?: number; servedAt?: number; weakParts?: Set<string> },
): MoveResult {
  const { questionId, now } = input;
  const events: RevealEvent[] = [];
  let refused: Refusal | null = null;
  let counted = false;

  const attemptedOf = (p: MarkedPart) => (p.kind === "self" ? p.given.trim() !== "" || !!p.paper : p.given.trim() !== "");
  const answerOf = (p: MarkedPart) => (p.kind === "self" && !p.given.trim() ? "#on-paper" : p.given);
  // The parts this check is a new try for.
  const prior = before.q[questionId];
  const trying = input.parts.filter((p) => {
    const m = prior?.p[p.label];
    if (m?.r || !attemptedOf(p)) return false;
    return !(m && m.t > 0 && m.h === answerHash(answerOf(p)));
  });
  const servedKnown = input.servedAt !== undefined || before.sv[questionId] !== undefined;
  if (trying.length === 0 && servedKnown) return { state: before, events, refused, counted };
  const state = clone(before);
  const budget = input.budgetMarks ?? trying.reduce((sum, p) => sum + p.marks, 0);
  const slow = !tooFast(input.servedAt ?? state.sv[questionId], now, budget, settings);
  const same = sameEverywhere(trying.map((p) => ({ key: p.label, kind: p.kind, given: p.given })));
  if (!servedKnown) state.sv[questionId] = now;
  if (trying.length === 0) return { state: prune(state, now), events, refused, counted };
  const memo = memoOf(state, questionId, now);

  for (const p of trying) {
    const m = (memo.p[p.label] ??= { t: 0 });
    // Tries already used up: this answer is not marked, only weighed.
    const spent = m.t >= 1 + settings.retries;
    m.t += 1;
    m.h = answerHash(answerOf(p));
    if (m.g === undefined) {
      m.g = p.got;
      counted = true;
    }
    const weak = !slow || same.has(p.label) || !!input.weakParts?.has(p.label) || (p.kind === "self" ? !!p.given.trim() && weakContent(p.given, "self") : weakContent(p.given, p.kind));
    if (p.kind === "self") {
      // Written working, or done on paper: the scheme opens so the lines can be ticked.
      const held = gateReveal(state, settings, now, weak);
      if (held) {
        refused = held;
        noteRefusal(state, now);
        m.t -= 1;
        delete m.h;
        continue;
      }
      m.r = "p";
      record(state, settings, now, questionId, p.label, "p", weak);
      events.push({ questionId, part: p.label, route: "self", weak });
    } else if (!spent && p.got >= p.marks) {
      m.r = "c";
      record(state, settings, now, questionId, p.label, "c", false);
      events.push({ questionId, part: p.label, route: "correct", weak: false });
    } else if (m.t >= 1 + settings.retries) {
      const held = gateReveal(state, settings, now, weak);
      if (held) {
        refused = held;
        noteRefusal(state, now);
        continue;
      }
      m.r = "w";
      record(state, settings, now, questionId, p.label, "w", weak);
      events.push({ questionId, part: p.label, route: "second-try", weak });
    }
  }
  return { state: prune(state, now), events, refused, counted };
}

/**
 * "I'm stuck" on one part: the method step, now. Weak only when pressed sooner than
 * `minSecondsPerMark` a mark after the question was served, or over filler typed in the box:
 * an honest student who reads, thinks and is stuck with nothing written is not weak (owner, 25 Dec).
 * Stuck before any try sets the part's counted marks to 0. In a mastery set an untried part opens
 * only through give-up (`needsTry`).
 */
export function stuck(
  before: RevealState,
  settings: RevealSettings,
  input: { questionId: string; part: MarkedPart; now: number; needsTry?: boolean; servedAt?: number },
): MoveResult & { ok: boolean } {
  const state = clone(before);
  const { questionId, part, now } = input;
  const memo = memoOf(state, questionId, now);
  const m = (memo.p[part.label] ??= { t: 0 });
  if (m.r) return { state: before, events: [], refused: null, counted: false, ok: true };
  if (input.needsTry && m.t === 0) return { state: before, events: [], refused: null, counted: false, ok: false };
  const weak = (part.given.trim() !== "" && weakContent(part.given, part.kind)) || tooFast(input.servedAt ?? state.sv[questionId], now, part.marks, settings);
  const held = gateReveal(state, settings, now, weak);
  if (held) {
    noteRefusal(state, now);
    return { state, events: [], refused: held, counted: false, ok: true };
  }
  let counted = false;
  if (m.g === undefined) {
    m.g = 0;
    counted = true;
  }
  m.r = "s";
  record(state, settings, now, questionId, part.label, "s", weak);
  return { state: prune(state, now), events: [{ questionId, part: part.label, route: "stuck", weak }], refused: null, counted, ok: true };
}

/** "I give up on this question": every part not yet open opens in full; untried parts count 0. */
export function giveUp(before: RevealState, settings: RevealSettings, input: { questionId: string; parts: MarkedPart[]; now: number }): MoveResult {
  const state = clone(before);
  const { questionId, now } = input;
  const memo = memoOf(state, questionId, now);
  const closed = input.parts.filter((p) => !memo.p[p.label]?.r);
  if (closed.length === 0) return { state: before, events: [], refused: null, counted: false };
  // Giving up writes nothing worth weighing for the parts never tried.
  const weakAny = closed.some((p) => !memo.p[p.label]?.t || weakContent(p.given, p.kind));
  const held = gateReveal(state, settings, now, weakAny);
  if (held) {
    noteRefusal(state, now);
    return { state, events: [], refused: held, counted: false };
  }
  const events: RevealEvent[] = [];
  let counted = false;
  for (const p of closed) {
    const m = (memo.p[p.label] ??= { t: 0 });
    const weak = !m.t || weakContent(p.given, p.kind);
    if (m.g === undefined) {
      m.g = 0;
      counted = true;
    }
    m.r = "g";
    m.f = 1;
    record(state, settings, now, questionId, p.label, "g", weak);
    events.push({ questionId, part: p.label, route: "give-up", weak });
  }
  return { state: prune(state, now), events, refused: null, counted };
}

/**
 * "Show worked solution" (an opened part: right, or self-marked) or "Show full solution" (the
 * method step showing). Only an opened part may; in fair-use mode the full solution after the
 * method step waits out the cool-down. Logged as "f".
 */
export function openFull(before: RevealState, settings: RevealSettings, input: { questionId: string; label: string; now: number }): MoveResult & { ok: boolean } {
  const state = clone(before);
  const m = state.q[input.questionId]?.p[input.label];
  if (!m?.r) return { state: before, events: [], refused: null, counted: false, ok: false };
  if (m.f) return { state: before, events: [], refused: null, counted: false, ok: true };
  if (m.r === "w" || m.r === "s") {
    const held = gateReveal(state, settings, input.now, false);
    if (held) {
      noteRefusal(state, input.now);
      return { state, events: [], refused: held, counted: false, ok: true };
    }
  }
  m.f = 1;
  state.q[input.questionId].a = input.now;
  state.lr = input.now;
  log(state, [input.now, input.questionId, input.label, "f", 0]);
  return { state, events: [{ questionId: input.questionId, part: input.label, route: "full", weak: false }], refused: null, counted: false, ok: true };
}

/** The marks that count for a question: each part's first try (stuck or give-up before trying: 0). */
export function countedMarks(memo: QuestionMemo | undefined): number {
  return Object.values(memo?.p ?? {}).reduce((sum, m) => sum + (m.g ?? 0), 0);
}

/* ── What the browser is sent ────────────────────────────────────────── */

export type PartReveal = {
  stage: RevealStage;
  route: RevealRoute | null;
  /** Tries left before the method step. */
  triesLeft: number;
  /** "I'm stuck" may be offered. */
  stuck: boolean;
  /** A trial's share of worked solutions is used up: the solution is the trial's note. */
  withheld?: boolean;
  /** The marks that count for this part (its first try), when that try differs from what is shown. */
  counted?: number;
};

/** A marked part as views carry it (questions.ts ViewPartResult), kept structural so this file stays pure. */
type ViewPart = {
  label: string;
  kind: PartKind;
  got: number;
  max: number;
  correct: boolean;
  given: string;
  note: string | null;
  solutionHtml: string;
  expectedHtml: string | null;
  scheme: { code: string; marks: number; text: string; html: string; index?: number }[];
  claimable: boolean[];
  reveal?: PartReveal;
};
type View<P extends ViewPart> = { got: number; max: number; parts: P[]; giveUp?: boolean };

/** The method step: the first M line, else the first line. */
export function methodIndex(scheme: { code: string }[]): number {
  const at = scheme.findIndex((item) => item.code.startsWith("M"));
  return at >= 0 ? at : 0;
}

/**
 * A full marked view cut down to what this learner may see now. Everything a stage does not show
 * is removed here, on the server: the answer, the mark scheme, the worked solution. `opts.mastery`:
 * an untried part opens only through give-up, which the question offers while any part is shut.
 */
export function revealView<P extends ViewPart, V extends View<P>>(view: V, memo: QuestionMemo | undefined, settings: RevealSettings, opts: { mastery?: boolean } = {}): V {
  const parts = view.parts.map((part): P => {
    const m = memo?.p[part.label];
    const stage = stageOf(m, settings);
    const triesLeft = Math.max(0, 1 + settings.retries - (m?.t ?? 0));
    const reveal: PartReveal = { stage, route: m?.r ? ROUTE_NAME[m.r] : null, triesLeft, stuck: !isRevealed(stage) && !(opts.mastery && !m?.t) };
    const indexed = part.scheme.map((item, i) => ({ ...item, index: i }));
    if (stage === "open") {
      return { ...part, got: 0, correct: false, given: "", note: null, solutionHtml: "", expectedHtml: null, scheme: [], claimable: [], reveal };
    }
    if (stage === "retry" || stage === "held") {
      // Held: the answer on screen was not marked, so nothing about it is said.
      return { ...part, got: m?.g ?? 0, correct: false, note: stage === "held" ? null : part.note, solutionHtml: "", expectedHtml: null, scheme: [], claimable: [], reveal };
    }
    // An opened part reports what was recorded, never a fresh marking of what was sent now: checking
    // guesses against an opened part says nothing about whether they are right.
    const earned = m?.r === "c";
    const self = m?.r === "p";
    const got = earned ? part.max : self ? part.got : (m?.g ?? 0);
    if (earned && m?.g !== undefined && m.g < part.max) reveal.counted = m.g;
    // Method lines may be claimed on a part that was tried and not right, as before; decided from the record, not from this request.
    const claims = self ? part.claimable : part.scheme.map((item) => !earned && item.code.startsWith("M") && (m?.t ?? 0) > 0);
    const shown = { ...part, got, correct: earned, note: self ? part.note : null, scheme: indexed, claimable: claims, reveal };
    if (stage === "method") {
      const k = methodIndex(part.scheme);
      return { ...shown, solutionHtml: "", expectedHtml: null, scheme: indexed.slice(k, k + 1), claimable: claims.map((on, i) => on && i === k) };
    }
    if (stage === "scheme") return { ...shown, solutionHtml: "" };
    return shown;
  });
  const shut = parts.some((p) => !isRevealed(p.reveal?.stage ?? "open"));
  // The question's marks are the ones that count: each part's first try.
  const total = parts.reduce((sum, p) => sum + (p.reveal?.counted ?? p.got), 0);
  return { ...view, got: total, parts, giveUp: !!opts.mastery && shut };
}

/** Does this result follow the reveal rule (some part carries a stage)? Results without one are today's full results. */
export function hasReveal(result: { parts: { reveal?: PartReveal }[] } | null | undefined): boolean {
  return !!result?.parts.some((p) => p.reveal);
}

import { Prisma } from "@prisma/client";

import { toMoney } from "@/lib/money/decimal";

import type { ConditionLeaf, ConditionNode } from "./types";

/**
 * Does this record match this rule's conditions?
 *
 * Pure: no database, and no clock of its own. `now` arrives as a parameter
 * because one run has to evaluate every leaf against the same instant — a tree
 * that read the clock twice could call the same lead both older than 120
 * minutes and newer than 120 minutes — and because a test cannot pin a clock
 * it cannot reach.
 *
 * The engine's correctness sits on this file. A wrong `false` is a rule that
 * silently never fires; a wrong `true` is an automated action taken against a
 * record nobody meant to touch. Neither announces itself, so the rules below
 * are stated rather than inferred, and each one has a hand-computed case in
 * `__tests__/conditions.test.ts`.
 *
 * Four decisions that are not obvious, and are easy to get backwards:
 *
 *   - A field MISSING from the record is not a field that is NULL on it.
 *     `status: null` means "this lead has no status yet"; `status` absent means
 *     the caller selected columns that do not include it, or the rule names a
 *     field this subject type does not have. Only `is-set` and `is-empty` look
 *     at that difference; every other op is false against a missing field
 *     rather than guessing which of the two was meant.
 *
 *   - Comparisons never lean on JavaScript coercion. `"10" > 9` is true in JS,
 *     which would make one "over 9" rule fire on a text field holding "10" and
 *     not on one holding "9". Two numbers compare as numbers; anything else
 *     compares as text.
 *
 *   - The negative ops (`neq`, `not-contains`, `not-in`) negate their positive
 *     twin over a PRESENT field only. A null status IS "not cancelled" and that
 *     rule must fire on it — otherwise the rows most likely to need attention
 *     are the ones quietly skipped. A rule naming a field that does not exist
 *     still matches nothing, because the alternative is firing on every row in
 *     the table.
 *
 *   - Nothing is case-folded, `contains` included. One rule for every op is
 *     easier to hold in your head than per-op exceptions, and an operator who
 *     needs both spellings can write an `any` of two leaves.
 */

const MINUTE = 60_000;

/**
 * "This record has no such field", as distinct from "this field is null".
 *
 * A symbol rather than `undefined`, because `undefined` is a value a record can
 * genuinely hold, and conflating the two is the exact distinction this module
 * exists to keep.
 */
const MISSING = Symbol("missing field");

/** Values that can be ordered against each other as text. */
function isScalar(value: unknown): value is string | number | boolean | bigint {
  const kind = typeof value;
  return kind === "string" || kind === "number" || kind === "boolean" || kind === "bigint";
}

function isNumeric(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && !Number.isNaN(value));
}

/**
 * Read `a.b.c` off the record, or report that it is not there.
 *
 * A path running through a null stops at MISSING rather than returning that
 * null: `tutor.city` on a lead with no tutor has no city at all, and calling it
 * an explicit null would make an `is-empty` rule fire on every unassigned lead.
 *
 * Own properties only. Prisma rows are plain objects, so nothing real is lost,
 * and it stops a hand-edited rule reading `constructor` off the prototype.
 */
function readField(subject: Record<string, unknown> | null, path: string): unknown {
  if (subject === null) return MISSING;

  let current: unknown = subject;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null) return MISSING;
    if (!Object.prototype.hasOwnProperty.call(current, key)) return MISSING;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Absence of a value, for a field that exists.
 *
 * `0` and `false` are values, not absences: `is-empty` on a zero balance or an
 * unticked flag must be false, or "no amount recorded" matches every package
 * that has been fully consumed. A whitespace-only string counts as empty
 * because it reaches the database from a form, and nobody means it.
 */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

/**
 * Milliseconds for a Date or an ISO-shaped string; null for anything else.
 *
 * The shape test before `Date.parse` is not decoration. V8 reads `"5"` as May
 * 2001 and `"12"` as December 2001, so an `older-than-minutes` leaf pointed at
 * a text column would compare invented timestamps instead of declining to
 * match. A bare number is refused for the same reason: a number on one of these
 * records is far more often a count or a session total than an epoch.
 */
function toTime(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "string" && ISO_DATE.test(value)) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/**
 * Three-way compare, or null when the two values cannot be ordered at all.
 *
 * Null is the answer for a null field, an object, or a mismatch like a Date
 * against a list — never a guess. Callers turn that into `false` for the
 * positive ops, and the null has to be checked explicitly rather than left to
 * fall through: in JS, `null >= 0` is true.
 */
function compare(left: unknown, right: unknown): number | null {
  // A money column arrives as a Decimal and the rule's threshold as a number or
  // a string typed into a form. Comparing those as text orders 900 after 1000,
  // and comparing them as floats is what `src/lib/money` exists to prevent, so
  // both sides go through `toMoney`. It throws on anything that is not an
  // amount, which is this function's "not comparable" answer.
  if (left instanceof Prisma.Decimal || right instanceof Prisma.Decimal) {
    try {
      return toMoney(left).comparedTo(toMoney(right));
    } catch {
      return null;
    }
  }

  if (isNumeric(left) && isNumeric(right)) {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  // A Date on either side compares as a date, so `createdAt` can be matched
  // against an ISO string in the rule. Text ordering would be right for ISO
  // strings by luck and wrong for a Date's `toString()`.
  if (left instanceof Date || right instanceof Date) {
    const leftMs = toTime(left);
    const rightMs = toTime(right);
    if (leftMs === null || rightMs === null) return null;
    return leftMs < rightMs ? -1 : leftMs > rightMs ? 1 : 0;
  }

  if (!isScalar(left) || !isScalar(right)) return null;

  const leftText = String(left);
  const rightText = String(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

/** Substring for text, membership for a list. */
function containsValue(actual: unknown, needle: unknown): boolean {
  if (Array.isArray(actual)) return actual.some((item) => compare(item, needle) === 0);
  if (typeof actual === "string") return isScalar(needle) && actual.includes(String(needle));
  return false;
}

/** Minutes from a leaf's `value`, which a form may have stored as a string. */
function toMinutes(value: unknown): number | null {
  const minutes =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  // Guarded rather than `Number(value)` alone, because `Number(null)` and
  // `Number("")` are both 0 — which would turn a half-built leaf into "older
  // than zero minutes", true for every row that has a date on it.
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : null;
}

function evaluateLeaf(
  leaf: ConditionLeaf,
  subject: Record<string, unknown> | null,
  now: Date,
): boolean {
  const actual = readField(subject, leaf.field);

  // The only two ops allowed to see a missing field, and they report it the
  // same way: both false. They are NOT each other's negation — if `is-empty`
  // were `!is-set` it would be true for every field a record does not have, and
  // a rule evaluated against a null subject would start firing.
  if (leaf.op === "is-set") return actual !== MISSING && !isEmptyValue(actual);
  if (leaf.op === "is-empty") return actual !== MISSING && isEmptyValue(actual);

  if (actual === MISSING) return false;

  const cmp = compare(actual, leaf.value);

  switch (leaf.op) {
    case "eq":
      return cmp === 0;
    // `cmp !== 0` on purpose, not by oversight: an incomparable pair gives
    // null, and that is the case where the field holds something the value
    // cannot equal — a null status is not "active". See the header note on the
    // negative ops.
    case "neq":
      return cmp !== 0;
    case "gt":
      return cmp !== null && cmp > 0;
    case "gte":
      return cmp !== null && cmp >= 0;
    case "lt":
      return cmp !== null && cmp < 0;
    case "lte":
      return cmp !== null && cmp <= 0;
    case "contains":
      return containsValue(actual, leaf.value);
    case "not-contains":
      return !containsValue(actual, leaf.value);
    // Both halves require the list. A `not-in` whose list was never filled in
    // would otherwise match every record, and that is the expensive direction
    // to be wrong in when the action on the other side is an email.
    case "in":
      return Array.isArray(leaf.value) && leaf.value.some((item) => compare(actual, item) === 0);
    case "not-in":
      return Array.isArray(leaf.value) && !leaf.value.some((item) => compare(actual, item) === 0);
    case "older-than-minutes":
    case "newer-than-minutes": {
      const at = toTime(actual);
      const minutes = toMinutes(leaf.value);
      if (at === null || minutes === null) return false;
      const ageMs = now.getTime() - at;
      // `>=` on the older side, so the two ops are exact complements with no
      // gap between them. The boundary row matters: the scheduler sweeps on a
      // tick, timestamps are stored to the second, and "escalate at 2h" has to
      // catch the lead that is 120 minutes old rather than leave it for the
      // next sweep.
      return leaf.op === "older-than-minutes"
        ? ageMs >= minutes * MINUTE
        : ageMs < minutes * MINUTE;
    }
    default:
      return false;
  }
}

/**
 * Walk the tree.
 *
 * `every` and `some` hand us the vacuous cases for free, and they are the right
 * ones: `{ all: [] }` is true because no condition was left unsatisfied, and
 * `{ any: [] }` is false because no condition succeeded. That asymmetry trips
 * people up, so it is worth saying out loud — "all of nothing" holds, "one of
 * nothing" cannot.
 *
 * The empty tree `{}` matches everything, per the note in `types.ts`: a rule
 * with no conditions always fires. A node carrying keys this function does not
 * recognise matches nothing instead — it is either a bug or output from a newer
 * builder, and matching every row on a node we cannot read is the failure that
 * costs money. `parseConditions` should have refused it long before here.
 */
export function evaluate(
  node: ConditionNode,
  subject: Record<string, unknown> | null,
  now: Date,
): boolean {
  const branch = node as Record<string, unknown>;

  if (Array.isArray(branch.all)) {
    return (branch.all as ConditionNode[]).every((child) => evaluate(child, subject, now));
  }
  if (Array.isArray(branch.any)) {
    return (branch.any as ConditionNode[]).some((child) => evaluate(child, subject, now));
  }
  if (branch.not !== undefined) {
    return !evaluate(branch.not as ConditionNode, subject, now);
  }
  if (typeof branch.field === "string" && typeof branch.op === "string") {
    return evaluateLeaf(node as ConditionLeaf, subject, now);
  }
  return Object.keys(branch).length === 0;
}

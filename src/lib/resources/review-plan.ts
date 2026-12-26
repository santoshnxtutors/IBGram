/**
 * "Keep this" and "remind me later": when a saved question, a saved topic or a mistake comes back.
 * Spaced review: each "Got it" moves it further away; "Still tricky" brings it back tomorrow.
 *
 * Pure: the caller passes the time.
 */

export const SAVED_KINDS = ["question", "topic", "mistake"] as const;
export type SavedKind = (typeof SAVED_KINDS)[number];

const DAY = 86_400_000;

/** Days until each review in turn; after the last "Got it" the item is finished. */
export const REVIEW_DAYS = [1, 3, 7, 21] as const;

/** What a student may ask for. "smart": IBGram spaces the reviews. */
export type RemindChoice = "none" | "smart" | "tomorrow" | "3-days" | "week" | { date: string };

export type ReviewPlan = { remindAt: Date | null; step: number; smart: boolean };

/** The furthest day a reminder may be set for. */
export const MAX_REMIND_DAYS = 366;

/** Null: not a choice this course knows, or a date in the past or too far away. */
export function planFor(choice: unknown, now: Date): ReviewPlan | null {
  const inDays = (days: number, smart = false): ReviewPlan => ({ remindAt: new Date(now.getTime() + days * DAY), step: 0, smart });
  if (choice === "none") return { remindAt: null, step: 0, smart: false };
  if (choice === "smart") return inDays(REVIEW_DAYS[0], true);
  if (choice === "tomorrow") return inDays(1);
  if (choice === "3-days") return inDays(3);
  if (choice === "week") return inDays(7);
  const date = choice && typeof choice === "object" ? (choice as { date?: unknown }).date : null;
  if (typeof date !== "string") return null;
  const at = new Date(date);
  const wait = at.getTime() - now.getTime();
  if (!Number.isFinite(wait) || wait <= 0 || wait > MAX_REMIND_DAYS * DAY) return null;
  return { remindAt: at, step: 0, smart: false };
}

/**
 * After a review. `step` is how many times in a row it was "Got it".
 *  - "Still tricky": back tomorrow, from the start of the spacing.
 *  - "Got it" on something with a single reminder: it stays on the list with no more reminders.
 *  - "Got it" when IBGram spaces it (always so for a mistake): the next gap, or finished.
 */
export function afterReview(item: { step: number; smart: boolean }, got: boolean, now: Date): ReviewPlan & { done: boolean } {
  if (!got) return { remindAt: new Date(now.getTime() + DAY), step: 0, smart: item.smart, done: false };
  if (!item.smart) return { remindAt: null, step: 0, smart: false, done: false };
  const step = item.step + 1;
  if (step >= REVIEW_DAYS.length) return { remindAt: null, step, smart: true, done: true };
  return { remindAt: new Date(now.getTime() + REVIEW_DAYS[step] * DAY), step, smart: true, done: false };
}

export const isDue = (item: { remindAt: Date | string | null }, now: number) => item.remindAt !== null && new Date(item.remindAt).getTime() <= now;

/* ── Command terms ─────────────────────────────────────────────────── */

/** IB command terms worth practising on their own: the ones that ask for reasoning, not only an answer. */
export const COMMAND_TERMS = ["Show that", "Prove", "Justify", "Verify", "Hence", "Explain", "Describe", "Sketch", "Comment", "Interpret", "Deduce", "Suggest", "Compare", "Evaluate", "Estimate", "Determine"] as const;
export type CommandTerm = (typeof COMMAND_TERMS)[number];

const TERM = new Map(COMMAND_TERMS.map((t) => [t, new RegExp(`\\b${t.replace(" ", "\\s+")}\\b`, "i")]));

/** The command terms a question's parts use. Only the parts are read: the stem tells the story, the parts give the task. */
export function commandTermsIn(parts: readonly { text: string }[]): CommandTerm[] {
  return COMMAND_TERMS.filter((t) => parts.some((p) => TERM.get(t)!.test(p.text)));
}

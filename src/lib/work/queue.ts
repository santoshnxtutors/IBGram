/**
 * What somebody owes today, and in what order they owe it.
 *
 * Pure, like the SLA clock next door: this decides ordering, which outcomes
 * exist, whether one may still be undone, and when a cover arrangement expires.
 * It writes nothing and it reads no clock of its own — `now` is always a
 * parameter — because a list that sorts itself one way on the server and
 * another in the browser is a hydration mismatch, and this console has shipped
 * two of those already.
 *
 * The vocabularies live here rather than in the page so that the server action
 * validating a form and the select offering the options cannot drift apart. A
 * `status` the page can set and the action rejects is a button that does
 * nothing.
 */

/** The six kinds of work. Mirrors the `type` comment on WorkItem. */
export const WORK_TYPES = [
  { value: "call", label: "Call" },
  { value: "followup", label: "Follow up" },
  { value: "document", label: "Document" },
  { value: "demo", label: "Demo" },
  { value: "problem", label: "Problem" },
  { value: "handover", label: "Handover" },
] as const;

export type WorkType = (typeof WORK_TYPES)[number]["value"];

const TYPE_VALUES = new Set<string>(WORK_TYPES.map((entry) => entry.value));

export function isWorkType(value: string): value is WorkType {
  return TYPE_VALUES.has(value);
}

/**
 * The one-tap outcomes, and the status each one leaves behind.
 *
 * Every outcome takes the item OFF the list. An outcome that left it open
 * would record what happened and change nothing an operator can see, so the
 * row would sit there all day wearing a label — which is how a queue stops
 * being believed. "I called and nobody picked up" ends this item; the operator
 * raises the next call as its own work with its own due time.
 *
 * "Blocked" is deliberately absent: that is what "Need help" is for, and it
 * raises the item into the Problems queue instead of quietly parking it.
 */
export const WORK_OUTCOMES = [
  { value: "done", label: "Done", status: "done" },
  { value: "no-answer", label: "No answer", status: "done" },
  { value: "rescheduled", label: "Rescheduled", status: "done" },
  { value: "not-needed", label: "Not needed", status: "cancelled" },
] as const;

export type WorkOutcome = (typeof WORK_OUTCOMES)[number]["value"];

const OUTCOME_STATUS: Record<string, string> = Object.fromEntries(
  WORK_OUTCOMES.map((entry) => [entry.value, entry.status]),
);

/**
 * The status an outcome implies, or null when the outcome is not one of ours.
 *
 * `Object.hasOwn`, because the value arrives from a form: `OUTCOME_STATUS["__proto__"]`
 * returns Object.prototype, which is truthy, and would sail straight past a
 * plain lookup into a database write.
 */
export function outcomeStatus(value: string): string | null {
  return Object.hasOwn(OUTCOME_STATUS, value) ? OUTCOME_STATUS[value]! : null;
}

export function outcomeLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return WORK_OUTCOMES.find((entry) => entry.value === value)?.label ?? value;
}

/** 1 is highest, matching the column default of 2 = normal. */
export const PRIORITIES = [
  { value: 1, label: "Urgent" },
  { value: 2, label: "Normal" },
  { value: 3, label: "Low" },
] as const;

const PRIORITY_LABEL: Record<number, string> = Object.fromEntries(
  PRIORITIES.map((entry) => [entry.value, entry.label]),
);

export function priorityLabel(value: number): string {
  return Object.hasOwn(PRIORITY_LABEL, value) ? PRIORITY_LABEL[value]! : `P${value}`;
}

/** A priority from a form, or the normal default. Never NaN, never out of range. */
export function parsePriority(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Object.hasOwn(PRIORITY_LABEL, parsed) ? parsed : 2;
}

/**
 * How long an outcome may be taken back.
 *
 * Two minutes, and the bound is the whole point. An "undo" with no deadline is
 * not an undo, it is a second edit that reverses an audited write and reads in
 * the trail as though the first one never happened. Two minutes covers the
 * actual failure — the wrong row was tapped — and nothing else. Past it the
 * operator reopens the item, which is an ordinary, visible change.
 */
export const UNDO_WINDOW_MS = 2 * 60_000;

export type UndoableItem = {
  status: string;
  completedAt: Date | null;
};

/** The moment after which an outcome is final. Null when nothing was recorded. */
export function undoDeadline(item: UndoableItem): Date | null {
  if (item.status === "open" || !item.completedAt) return null;
  return new Date(item.completedAt.getTime() + UNDO_WINDOW_MS);
}

export function canUndo(item: UndoableItem, now: Date): boolean {
  const deadline = undoDeadline(item);
  return deadline !== null && deadline.getTime() > now.getTime();
}

/**
 * How long a covering colleague holds somebody else's queue.
 *
 * Seven days, from the spec. The number matters less than the fact that there
 * is one: "move all work to…" without a return date is a transfer wearing the
 * word cover, and the person who took a week off comes back to an empty desk
 * while their colleague works two.
 */
export const GIVE_BACK_DAYS = 7;

export function giveBackDeadline(now: Date): Date {
  return new Date(now.getTime() + GIVE_BACK_DAYS * 24 * 60 * 60_000);
}

export type QueueItem = {
  id: string;
  status: string;
  priority: number;
  dueAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
};

export function isOverdue(item: { status: string; dueAt: Date | null }, now: Date): boolean {
  if (item.status !== "open") return false;
  return item.dueAt !== null && item.dueAt.getTime() <= now.getTime();
}

/** Local midnight, because "today" is the operator's day, not UTC's. */
export function startOfDay(now: Date): Date {
  const out = new Date(now);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function endOfDay(now: Date): Date {
  const out = new Date(now);
  out.setHours(23, 59, 59, 999);
  return out;
}

/** Open, and either undated or due by tonight. */
export function owedToday(item: { status: string; dueAt: Date | null }, now: Date): boolean {
  if (item.status !== "open") return false;
  return item.dueAt === null || item.dueAt.getTime() <= endOfDay(now).getTime();
}

/**
 * Everything that belongs on today's screen.
 *
 * Includes work already finished today, which is not padding: an outcome that
 * vanished from the list the instant it was recorded would take its Undo
 * control with it, and the undo would be reachable only in the seconds before
 * the page refreshed.
 */
export function onTodaysList(
  item: { status: string; dueAt: Date | null; completedAt: Date | null },
  now: Date,
): boolean {
  if (owedToday(item, now)) return true;
  return item.completedAt !== null && item.completedAt.getTime() >= startOfDay(now).getTime();
}

/**
 * Which band a row sits in. Overdue first, then scheduled, then undated, then
 * what has already been dealt with.
 *
 * Priority is a tiebreak inside a band and never the band itself, deliberately:
 * an "urgent" item due next Friday is not more pressing than a normal one that
 * was due yesterday, and sorting by priority first buries every late thing
 * under a pile of things that are merely important.
 */
function band(item: QueueItem, now: Date): number {
  if (item.status !== "open") return 3;
  if (isOverdue(item, now)) return 0;
  if (item.dueAt) return 1;
  return 2;
}

const time = (date: Date | null): number => (date ? date.getTime() : 0);

export function compareWork(a: QueueItem, b: QueueItem, now: Date): number {
  const bandA = band(a, now);
  const bandB = band(b, now);
  if (bandA !== bandB) return bandA - bandB;

  // Oldest deadline first, so the most overdue thing is the top row.
  if (bandA === 0 || bandA === 1) {
    const due = time(a.dueAt) - time(b.dueAt);
    if (due !== 0) return due;
  }

  // Most recently finished first: the row somebody just tapped — and may still
  // undo — is the one they are looking for.
  if (bandA === 3) {
    const finished = time(b.completedAt) - time(a.completedAt);
    if (finished !== 0) return finished;
  }

  if (a.priority !== b.priority) return a.priority - b.priority;
  const created = a.createdAt.getTime() - b.createdAt.getTime();
  if (created !== 0) return created;
  // Stable for two rows created in the same millisecond, which a bulk insert
  // does routinely.
  return a.id.localeCompare(b.id);
}

export function orderWork<T extends QueueItem>(items: readonly T[], now: Date): T[] {
  return [...items].sort((a, b) => compareWork(a, b, now));
}

/** Inside this many minutes of its deadline, a row warns before it goes red. */
export const DUE_SOON_MINUTES = 60;

export type WorkSpine = "idle" | "active" | "attention" | "danger" | "done";

/**
 * The ledger spine for a row. Red for late, orange for a raised problem or a
 * deadline inside the hour, grey once it is finished.
 */
export function workSpine(
  item: { status: string; dueAt: Date | null; needsHelp?: boolean },
  now: Date,
): WorkSpine {
  if (item.status !== "open") return "done";
  if (isOverdue(item, now)) return "danger";
  if (item.needsHelp) return "attention";
  if (item.dueAt && item.dueAt.getTime() - now.getTime() <= DUE_SOON_MINUTES * 60_000) {
    return "attention";
  }
  return "idle";
}

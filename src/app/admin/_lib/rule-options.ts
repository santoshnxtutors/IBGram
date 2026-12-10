/**
 * The vocabulary of the rule builder, and the sentence it renders.
 *
 * Deliberately free of `server-only`, Prisma and React: the client builder
 * imports it to fill its dropdowns and to redraw the sentence as the operator
 * types, and the server imports it to describe rules already stored. The same
 * split `macro-schema.ts` and `admin-permissions.ts` exist for — and the reason
 * it cannot live in `rule-actions.ts`, where a `"use server"` directive forbids
 * exporting anything but async functions.
 *
 * `describeRule` is the important thing here. A rule is a tree of operators and
 * literals, and an operator reading one back has no way to tell "value > 5000"
 * from "value > '5000'" or to notice that an `any` was meant to be an `all`.
 * The sentence is how they check the rule says what they meant, so it is
 * generated from the stored shape — never typed alongside it. The page renders
 * it from the Json columns and the builder renders it from the live form state,
 * which is what makes the editor's sentence a real preview rather than a
 * promise about one.
 *
 * Every `describe*` function takes `unknown` on purpose. The builder calls them
 * on a half-finished draft and the page calls them on a Json column that may
 * hold anything at all, including whatever an older build wrote; refusing to
 * render would leave both callers with a blank where the explanation should be.
 */

import { WIRED_EVENTS, type Action, type ConditionOp, type SubjectType, type Trigger } from "@/lib/automation/types";

import { isMoneyKey } from "./money-fields";

/* -------------------------------------------------------------------------- */
/* Option lists                                                               */
/* -------------------------------------------------------------------------- */

export type Option<T extends string> = { value: T; label: string; detail: string };

export const TRIGGER_KINDS: ReadonlyArray<Option<Trigger["kind"]>> = [
  {
    value: "event",
    label: "Something happens",
    detail: "A named event, raised by the app the moment it occurs. One run per event.",
  },
  {
    value: "schedule",
    label: "On a clock",
    detail: "Sweeps matching records every so often. Each sweep evaluates every candidate.",
  },
  {
    value: "condition",
    label: "A record matches",
    detail: "Fires once when a record starts to match (checked every few minutes), and again only after it stops matching and matches again.",
  },
];

export const SUBJECT_OPTIONS: ReadonlyArray<{ value: SubjectType; label: string }> = [
  { value: "Lead", label: "Lead" },
  { value: "Tutor", label: "Tutor" },
  { value: "StudentProfile", label: "Student" },
  { value: "Payment", label: "Payment" },
  { value: "TuitionPackage", label: "Package" },
  { value: "DemoBooking", label: "Demo booking" },
  { value: "WorkItem", label: "Job" },
];

/**
 * How many values an operator takes, which decides what the form shows.
 *
 *   - `none`    — the field itself is the whole test.
 *   - `one`     — a single literal.
 *   - `list`    — comma separated; stored as an array.
 *   - `minutes` — a number of minutes, counted back from now.
 */
export type OperatorArity = "none" | "one" | "list" | "minutes";

/**
 * `label` is what the dropdown shows; `phrase` is what the sentence reads.
 *
 * They are separate because a dropdown wants "older than" sitting beside a
 * minutes box, while the sentence has to carry the unit itself — "createdAt is
 * older than 120 minutes" is a sentence, "createdAt older than 120" is not.
 */
export const OPERATORS: ReadonlyArray<{
  value: ConditionOp;
  label: string;
  phrase: string;
  arity: OperatorArity;
}> = [
  { value: "eq", label: "is", phrase: "is", arity: "one" },
  { value: "neq", label: "is not", phrase: "is not", arity: "one" },
  { value: "gt", label: "is more than", phrase: "is more than", arity: "one" },
  { value: "gte", label: "is at least", phrase: "is at least", arity: "one" },
  { value: "lt", label: "is less than", phrase: "is less than", arity: "one" },
  { value: "lte", label: "is at most", phrase: "is at most", arity: "one" },
  { value: "contains", label: "contains", phrase: "contains", arity: "one" },
  { value: "not-contains", label: "does not contain", phrase: "does not contain", arity: "one" },
  { value: "in", label: "is one of", phrase: "is one of", arity: "list" },
  { value: "not-in", label: "is none of", phrase: "is none of", arity: "list" },
  { value: "is-set", label: "has a value", phrase: "has a value", arity: "none" },
  { value: "is-empty", label: "is empty", phrase: "is empty", arity: "none" },
  {
    value: "older-than-minutes",
    label: "is older than",
    phrase: "is older than",
    arity: "minutes",
  },
  {
    value: "newer-than-minutes",
    label: "is newer than",
    phrase: "is newer than",
    arity: "minutes",
  },
];

export const ACTION_OPTIONS: ReadonlyArray<Option<Action["type"]>> = [
  { value: "assign", label: "Assign it", detail: "Give the record an owner." },
  { value: "notify", label: "Notify someone", detail: "A console notification. Urgent ones page." },
  { value: "email", label: "Send an email", detail: "Needs a template that already exists." },
  { value: "set-field", label: "Set a field", detail: "Writes one column to a literal value." },
  { value: "create-job", label: "Create a job", detail: "Puts the work on somebody's queue." },
  { value: "webhook", label: "Call a webhook", detail: "HTTPS only. The slowest action by far." },
  { value: "wait", label: "Wait", detail: "Holds the remaining actions for N minutes." },
];

export const ASSIGN_STRATEGIES: ReadonlyArray<Option<"round-robin" | "least-loaded" | "named">> = [
  { value: "round-robin", label: "Round robin", detail: "In turn, continuing from the last one." },
  { value: "least-loaded", label: "Least loaded", detail: "Whoever is carrying the least." },
  { value: "named", label: "A named person", detail: "Always the same person." },
];

/**
 * The columns each subject row actually carries, offered as suggestions.
 *
 * This list exists because of the single worst failure this engine has, which
 * `starter-rules.ts` documents at length: a leaf naming a field the record does
 * not carry is not an error. `conditions.ts` reports it as MISSING and every
 * operator but `has a value` / `is empty` is false against it — so a typo is a
 * rule that never fires and never says why. A dropdown would be stricter, but
 * the engine accepts any column name and a stored rule may legitimately name
 * one added since, so the input stays free text with these as a datalist.
 *
 * Taken from `database/prisma/schema.prisma`. Relations and arrays are left
 * out: a leaf compares a column to a literal, so `tutor.rating` is not a field
 * a condition can read.
 */
export const SUBJECT_FIELDS: Record<SubjectType, readonly string[]> = {
  Lead: [
    "stage",
    "source",
    "sourceType",
    "ownerId",
    "teamId",
    "subject",
    "curriculum",
    "city",
    "language",
    "value",
    "currency",
    "slaDueAt",
    "firstResponseAt",
    "slaBreachedAt",
    "escalatedAt",
    "nextActionAt",
    "closedAt",
    "outcome",
    "createdAt",
    "updatedAt",
  ],
  Tutor: [
    "status",
    "slug",
    "displayName",
    "email",
    "phone",
    "experienceYears",
    "rating",
    "reviewCount",
    "hourlyRate",
    "currency",
    "verified",
    "approved",
    "deletedAt",
    "createdAt",
    "updatedAt",
  ],
  StudentProfile: [
    "status",
    "curriculum",
    "grade",
    "school",
    "city",
    "phone",
    "parentName",
    "createdAt",
    "updatedAt",
  ],
  Payment: [
    "status",
    "amount",
    "currency",
    "customerEmail",
    "customerPhone",
    "tutorId",
    "paymentMethod",
    "gatewayPaymentId",
    "paidAt",
    "createdAt",
    "updatedAt",
  ],
  TuitionPackage: [
    "status",
    "subject",
    "curriculum",
    "sessionsTotal",
    "sessionsUsed",
    "ratePerSession",
    "currency",
    "startsAt",
    "expiresAt",
    "studentId",
    "tutorId",
    "createdAt",
    "updatedAt",
  ],
  DemoBooking: [
    "status",
    "subject",
    "scheduledAt",
    "studentId",
    "tutorId",
    "cancelledAt",
    "noShowAt",
    "reminder24SentAt",
    "reminder1SentAt",
    "createdAt",
    "updatedAt",
  ],
  WorkItem: [
    "status",
    "type",
    "priority",
    "title",
    "assigneeId",
    "leadId",
    "dueAt",
    "needsHelp",
    "helpAnsweredAt",
    "completedAt",
    "outcome",
    "createdAt",
    "updatedAt",
  ],
};

/**
 * Whether a condition on `field` reads money: `Payment.amount`, `Lead.value`,
 * `Tutor.hourlyRate`. An event rule names no subject until it fires, so there
 * the field counts as money if it is money on any subject.
 *
 * A condition on money is a way to read it without `money.view`: "amount is
 * more than 5000 → notify me", or a test against one payment, answers yes or no
 * about a figure the person may not see. Every segment of a dotted path is
 * checked, so `payload.amount` is caught too.
 */
export function isMoneyField(field: string, subject: SubjectType | null): boolean {
  const subjects = subject ? [subject] : SUBJECT_OPTIONS.map((option) => option.value);
  return field.split(".").some((part) => subjects.some((model) => isMoneyKey(part, model)));
}

/** The money fields a condition tree tests, each once. Empty: anyone who runs automation may write it. */
export function moneyFieldsIn(node: unknown, subject: SubjectType | null): string[] {
  const found = new Set<string>();
  const walk = (current: unknown, depth: number) => {
    // Same bound as `countLeaves`: a deliberately deep tree must not recurse
    // until the stack gives out inside a server action.
    if (depth > 20 || !current || typeof current !== "object" || Array.isArray(current)) return;
    const record = current as Record<string, unknown>;
    if (Array.isArray(record.all)) record.all.forEach((child) => walk(child, depth + 1));
    else if (Array.isArray(record.any)) record.any.forEach((child) => walk(child, depth + 1));
    else if (record.not !== undefined) walk(record.not, depth + 1);
    else if (typeof record.field === "string" && isMoneyField(record.field, subject)) found.add(record.field);
  };
  walk(node, 0);
  return [...found];
}

/**
 * Event keys worth suggesting — which is to say, the ones a rule already uses.
 *
 * Short, and honestly so: nothing in the app calls `fireEvent` yet, so an event
 * rule fires only once an emitter is wired for its key. A longer list of
 * plausible-looking keys would read as a menu of events that work, and every
 * one of them would produce a rule that silently never runs.
 */
export const SUGGESTED_EVENTS: readonly string[] = WIRED_EVENTS;

/** Minutes offered for a schedule. The engine accepts any integer above zero. */
export const SCHEDULE_INTERVALS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 5, label: "Every 5 minutes" },
  { value: 15, label: "Every 15 minutes" },
  { value: 60, label: "Every hour" },
  { value: 360, label: "Every 6 hours" },
  { value: 1440, label: "Every day" },
];

/* -------------------------------------------------------------------------- */
/* The sentence                                                               */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function operatorOf(op: unknown) {
  return OPERATORS.find((candidate) => candidate.value === op);
}

/** Said out loud rather than left blank: an empty tree matches everything. */
const EVERY_RECORD = "every record matches";

export function subjectLabel(value: unknown): string {
  const found = SUBJECT_OPTIONS.find((option) => option.value === value);
  return found ? found.label : "record";
}

/** "every 15 minutes", "every hour", "every day" — never "every 1440 minutes". */
function intervalPhrase(minutes: number): string {
  if (minutes === 60) return "every hour";
  if (minutes === 1440) return "every day";
  if (minutes % 1440 === 0) return `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

/**
 * A literal, written so its TYPE is visible.
 *
 * Strings are quoted and numbers are not, which is the point: the builder
 * infers a type from what was typed, so `5000` is saved as a number and
 * `5,000` as a string — and against a numeric column the second quietly
 * matches nothing. Seeing `is more than "5,000"` in the sentence is the only
 * warning an operator gets before saving, so the quotes have to be there.
 */
function literal(value: unknown): string {
  if (value === undefined) return "…";
  if (value === null) return "nothing";
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? "nothing at all" : value.map(literal).join(" or ");
  }
  return JSON.stringify(value);
}

function describeLeaf(leaf: Record<string, unknown>): string {
  const field = typeof leaf.field === "string" && leaf.field ? leaf.field : "a field";
  const op = operatorOf(leaf.op);
  if (!op) return `${field} — pick a test`;

  if (op.arity === "none") return `${field} ${op.phrase}`;
  if (op.arity === "minutes") {
    const minutes = Number(leaf.value);
    return Number.isFinite(minutes)
      ? `${field} ${op.phrase} ${minutes} minutes`
      : `${field} ${op.phrase} … minutes`;
  }
  return `${field} ${op.phrase} ${literal(leaf.value)}`;
}

/**
 * The condition tree in words.
 *
 * `depth` only decides whether a branch is wrapped in brackets. The outermost
 * `all` reads as a flat "A and B and C"; anything nested inside it gets
 * brackets, because "a and b or c" means two different things and the operator
 * has no other way to see which one they built.
 */
export function describeConditions(conditions: unknown, depth = 0): string {
  if (conditions === null || conditions === undefined) return EVERY_RECORD;
  if (!isRecord(conditions)) return "conditions that cannot be read";
  if (Object.keys(conditions).length === 0) return EVERY_RECORD;

  for (const [key, joiner] of [
    ["all", " and "],
    ["any", " or "],
  ] as const) {
    const children = conditions[key];
    if (!Array.isArray(children)) continue;
    if (children.length === 0) return EVERY_RECORD;
    const parts = children.map((child) => describeConditions(child, depth + 1));
    if (parts.length === 1) return parts[0]!;
    const joined = parts.join(joiner);
    return depth === 0 ? joined : `(${joined})`;
  }

  if (conditions.not !== undefined) {
    return `not (${describeConditions(conditions.not, depth + 1)})`;
  }

  return describeLeaf(conditions);
}

export function describeTrigger(trigger: unknown): string {
  if (!isRecord(trigger)) return "When … (the trigger is not finished)";

  if (trigger.kind === "event") {
    const event = typeof trigger.event === "string" && trigger.event ? trigger.event : "…";
    return `When ${event} happens`;
  }
  if (trigger.kind === "schedule") {
    const minutes = Number(trigger.everyMinutes);
    const interval = Number.isFinite(minutes) && minutes > 0 ? intervalPhrase(minutes) : "every …";
    return `${interval.charAt(0).toUpperCase()}${interval.slice(1)}, for each ${subjectLabel(trigger.subject)}`;
  }
  if (trigger.kind === "condition") {
    return `When a ${subjectLabel(trigger.subject)} starts to match`;
  }
  return "When … (the trigger is not finished)";
}

export function describeAction(action: unknown): string {
  if (!isRecord(action)) return "an action that cannot be read";

  switch (action.type) {
    case "assign": {
      if (action.strategy === "named") return "assign it to a named person";
      if (action.strategy === "least-loaded") return "assign it to whoever is least loaded";
      if (action.strategy === "round-robin") return "assign it round robin";
      return "assign it (no strategy chosen)";
    }
    case "notify": {
      const who = typeof action.staffId === "string" && action.staffId ? "a named person" : "the owner";
      const urgency = action.priority === "urgent" ? "urgently notify" : "notify";
      const title = typeof action.title === "string" && action.title ? `: ${literal(action.title)}` : "";
      return `${urgency} ${who}${title}`;
    }
    case "email": {
      const who = action.to === "staff" ? "the owner" : "the person on the record";
      const template =
        typeof action.templateKey === "string" && action.templateKey ? action.templateKey : "…";
      return `email ${who} using the ${template} template`;
    }
    case "set-field": {
      const field = typeof action.field === "string" && action.field ? action.field : "a field";
      return `set ${field} to ${literal(action.value)}`;
    }
    case "create-job": {
      const type = typeof action.jobType === "string" && action.jobType ? action.jobType : "…";
      const due = Number(action.dueInMinutes);
      const when = Number.isFinite(due) && due > 0 ? `, due in ${due} minutes` : "";
      return `create a ${type} job${when}`;
    }
    case "webhook": {
      const url = typeof action.url === "string" && action.url ? action.url : "…";
      return `POST to ${url}`;
    }
    case "wait": {
      const minutes = Number(action.minutes);
      return Number.isFinite(minutes) ? `wait ${minutes} minutes` : "wait … minutes";
    }
    default:
      return "do something unrecognised";
  }
}

export function describeActions(actions: unknown): string {
  if (!Array.isArray(actions) || actions.length === 0) return "do nothing — no actions yet";
  const parts = actions.map(describeAction);
  if (parts.length === 1) return parts[0]!;
  return `${parts.slice(0, -1).join(", ")} and then ${parts[parts.length - 1]}`;
}

/**
 * The whole rule as one sentence.
 *
 * Read by the operator before they save, and again from the table afterwards.
 * The clauses are "when / if / then" in that order because that is the order
 * the engine applies them, and a sentence that reorders them would be a
 * plausible-looking lie about what runs first.
 */
export function describeRule(trigger: unknown, conditions: unknown, actions: unknown): string {
  const when = describeTrigger(trigger);
  const condition = describeConditions(conditions);
  const then = describeActions(actions);
  const middle = condition === EVERY_RECORD ? `${condition}` : `if ${condition}`;
  return `${when}, ${middle}, then ${then}.`;
}

/* -------------------------------------------------------------------------- */
/* Shared limits                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Bounds the builder shows and the server enforces.
 *
 * Both sides import these rather than each holding a copy, so a form that
 * accepts a value the action will refuse cannot exist.
 */
export const RULE_LIMITS = {
  nameMin: 2,
  nameMax: 120,
  ceilingMin: 1,
  ceilingMax: 100_000,
  maxActions: 10,
  maxLeaves: 12,
  /** `requireConfirmed` refuses anything shorter, so the form says so too. */
  reasonMin: 8,
} as const;

/**
 * Can a rule with this trigger actually run today?
 *
 *   - `schedule`  — swept by `/api/automation/tick`. Works.
 *   - `event`     — works for the events in `WIRED_EVENTS`, which the app
 *                   raises through `emitEvent`. Any other event never fires.
 *   - `condition` — swept by `sweepConditionRules`, fired on false -> true.
 *
 * A rule that cannot fire is shown as such on its row rather than as Live
 * with a blank "Last run".
 */
export function canEverFire(trigger: unknown): boolean {
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) return false;
  const t = trigger as { kind?: unknown; event?: unknown };
  if (t.kind === "schedule" || t.kind === "condition") return true;
  return t.kind === "event" && typeof t.event === "string" && WIRED_EVENTS.includes(t.event);
}

/**
 * How many leaves a condition tree holds, counted across the whole tree.
 *
 * Per-group counting is the obvious approach and is trivially defeated by
 * nesting: twelve groups of twelve is a hundred and forty-four comparisons
 * re-run against every swept row on every tick.
 *
 * Depth is bounded too. A malformed or deliberately deep tree would otherwise
 * recurse until the stack gives out, and this runs inside a server action
 * handling a form post.
 */
export function countLeaves(node: unknown, depth = 0): number {
  if (depth > 20) return Number.MAX_SAFE_INTEGER;
  if (!node || typeof node !== "object" || Array.isArray(node)) return 0;

  const record = node as Record<string, unknown>;
  if (Array.isArray(record.all)) {
    return record.all.reduce<number>((sum, child) => sum + countLeaves(child, depth + 1), 0);
  }
  if (Array.isArray(record.any)) {
    return record.any.reduce<number>((sum, child) => sum + countLeaves(child, depth + 1), 0);
  }
  if (record.not !== undefined) return countLeaves(record.not, depth + 1);

  return typeof record.field === "string" ? 1 : 0;
}

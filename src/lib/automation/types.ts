/**
 * The shape of an automation rule, and of one run of it.
 *
 * This file is the contract. The engine is split across several modules —
 * condition evaluation, the action executor, the safety rails, the runner —
 * and every one of them reads and writes the types declared here. Keeping the
 * contract in one place is what stops `conditions.ts` and `run.ts` disagreeing
 * about what a leaf looks like, which is the kind of mismatch that typechecks
 * on both sides and fails only at runtime, inside a rule, on live data.
 *
 * Nothing here touches the database or Prisma. It is pure types plus the
 * narrowing helpers that turn the `Json` columns into something the rest of
 * the engine may trust, because `AutomationRule.trigger`, `.conditions` and
 * `.actions` are all `Json` — the database will happily hand back anything at
 * all, including whatever an older version of the builder wrote.
 */

/* -------------------------------------------------------------------------- */
/* Triggers                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What starts a rule.
 *
 *   - `event`    — something happened: "lead.created", "payment.failed".
 *   - `schedule` — a clock: run this every N minutes against matching rows.
 *   - `condition`— a state became true: "package has 2 sessions left".
 *
 * `schedule` and `condition` both need a `subject` so the scheduler knows what
 * to sweep; `event` does not, because the event carries its own subject.
 */
export type Trigger =
  | { kind: "event"; event: string }
  | { kind: "schedule"; everyMinutes: number; subject: SubjectType }
  | { kind: "condition"; subject: SubjectType };

/** The record types a rule can act on. */
export type SubjectType =
  | "Lead"
  | "Tutor"
  | "StudentProfile"
  | "Payment"
  | "TuitionPackage"
  | "DemoBooking"
  | "WorkItem";

export const SUBJECT_TYPES: SubjectType[] = [
  "Lead",
  "Tutor",
  "StudentProfile",
  "Payment",
  "TuitionPackage",
  "DemoBooking",
  "WorkItem",
];

/* -------------------------------------------------------------------------- */
/* Conditions                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The comparisons a leaf may make.
 *
 * `is-set` / `is-empty` exist because `eq: null` is ambiguous on a nullable
 * column — it cannot distinguish "explicitly null" from "this field does not
 * exist on this record", and those mean different things to an operator.
 */
export type ConditionOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "not-contains"
  | "in"
  | "not-in"
  | "is-set"
  | "is-empty"
  | "older-than-minutes"
  | "newer-than-minutes";

export type ConditionLeaf = {
  field: string;
  op: ConditionOp;
  value?: unknown;
};

/**
 * The and/or tree.
 *
 * `{}` — the empty tree — matches EVERYTHING, deliberately. A rule with no
 * conditions is a rule that always fires, which is a legitimate thing to build
 * ("every new lead gets a welcome email"). The alternative, treating empty as
 * matching nothing, makes a half-built rule look like a working one that never
 * triggers, which is far harder to diagnose.
 */
export type ConditionNode =
  | { all: ConditionNode[] }
  | { any: ConditionNode[] }
  | { not: ConditionNode }
  | ConditionLeaf
  | Record<string, never>;

/* -------------------------------------------------------------------------- */
/* Actions                                                                    */
/* -------------------------------------------------------------------------- */

export type Action =
  | { type: "assign"; strategy: "round-robin" | "least-loaded" | "named"; staffId?: string }
  | { type: "notify"; staffId?: string; title: string; body?: string; priority?: "normal" | "urgent" }
  | {
      type: "email";
      to: "subject" | "staff";
      templateKey: string;
      staffId?: string;
      /**
       * Minimum minutes between two sends of THIS rule to the same address.
       * Absent or 0 means no gap. A campaign gets `SEND_ONCE` from `parseRule`.
       */
      throttleMinutes?: number;
    }
  | { type: "set-field"; field: string; value: unknown }
  | { type: "create-job"; jobType: string; title: string; dueInMinutes?: number; assigneeId?: string }
  | { type: "webhook"; url: string; payload?: Record<string, unknown> }
  | { type: "wait"; minutes: number };

export const ACTION_TYPES: Action["type"][] = [
  "assign",
  "notify",
  "email",
  "set-field",
  "create-job",
  "webhook",
  "wait",
];

/* -------------------------------------------------------------------------- */
/* Runs                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One action's outcome, as stored in `AutomationRun.steps`.
 *
 * `would` is what makes dry-run worth having: it records the action the rule
 * WOULD have taken, in enough detail to review, without taking it.
 */
export type RunStep = {
  index: number;
  action: Action["type"];
  status: "done" | "skipped" | "failed" | "would";
  detail?: string;
  error?: string;
  /** Milliseconds this step took. Useful when a webhook is the slow one. */
  ms?: number;
};

/**
 * Why a run ended.
 *
 *   - `ok`       — every action completed (or was recorded, in a dry run).
 *   - `skipped`  — the conditions did not match. Not a failure.
 *   - `failed`   — an action threw.
 *   - `ceiling`  — the rule's hourly ceiling was crossed; it is now disabled.
 *   - `looped`   — loop detection stopped it at hop 3.
 *   - `killed`   — the global kill switch is on.
 */
export type RunStatus = "ok" | "skipped" | "failed" | "ceiling" | "looped" | "killed";

/** Everything one execution needs to know about itself. */
export type RunContext = {
  ruleId: string;
  subjectType: SubjectType | null;
  subjectId: string | null;
  /** The record the conditions are evaluated against. */
  subject: Record<string, unknown> | null;
  dryRun: boolean;
  /** 0 for a run a human or the scheduler started. */
  hop: number;
  parentRunId: string | null;
  /** Evaluated once per run so every step sees the same clock. */
  now: Date;
  /**
   * This run's own `AutomationRun.id`, once the row exists.
   *
   * Set by `runRule` before the actions start, so an action that causes a new
   * event (a webhook pointed back at this site) can name its parent and the
   * hop guard can count the chain. Null in a dry run and before the row is
   * written.
   */
  runId?: string | null;
};

export type RunResult = {
  runId: string | null;
  status: RunStatus;
  steps: RunStep[];
  error?: string;
};

/** A rule, narrowed out of its Json columns. Produced by `parseRule`. */
export type ParsedRule = {
  id: string;
  name: string;
  trigger: Trigger;
  conditions: ConditionNode;
  actions: Action[];
  enabled: boolean;
  dryRun: boolean;
  hourlyCeiling: number;
};

/* -------------------------------------------------------------------------- */
/* Narrowing the Json columns                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The database hands back `Json`, which is to say: anything.
 *
 * A rule written by an older build, hand-edited in psql, or half-saved by a
 * crashed request is all the same shape to Prisma — `unknown`. These guards
 * are what stand between that and the engine, and they are deliberately total:
 * anything unrecognised is rejected rather than coerced, because a rule that
 * silently becomes a DIFFERENT rule is worse than one that refuses to run and
 * says so in its trace.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseTrigger(value: unknown): Trigger | null {
  if (!isRecord(value)) return null;
  const kind = value.kind;

  if (kind === "event") {
    return typeof value.event === "string" && value.event ? { kind: "event", event: value.event } : null;
  }
  if (kind === "schedule") {
    const everyMinutes = Number(value.everyMinutes);
    const subject = value.subject;
    if (!Number.isFinite(everyMinutes) || everyMinutes < 1) return null;
    if (!isSubjectType(subject)) return null;
    return { kind: "schedule", everyMinutes: Math.floor(everyMinutes), subject };
  }
  if (kind === "condition") {
    return isSubjectType(value.subject) ? { kind: "condition", subject: value.subject } : null;
  }
  return null;
}

export function isSubjectType(value: unknown): value is SubjectType {
  return typeof value === "string" && (SUBJECT_TYPES as string[]).includes(value);
}

const OPS: ConditionOp[] = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "not-contains",
  "in",
  "not-in",
  "is-set",
  "is-empty",
  "older-than-minutes",
  "newer-than-minutes",
];

export function isConditionOp(value: unknown): value is ConditionOp {
  return typeof value === "string" && (OPS as string[]).includes(value);
}

/**
 * Narrow a stored condition tree.
 *
 * Returns the empty tree — which matches everything — only when the input IS
 * empty. Malformed input returns `null` so the caller can refuse the rule,
 * rather than being handed a tree that quietly matches every record in the
 * table.
 */
export function parseConditions(value: unknown): ConditionNode | null {
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) return null;
  if (Object.keys(value).length === 0) return {};

  if (Array.isArray(value.all)) {
    const children = value.all.map(parseConditions);
    return children.every((child): child is ConditionNode => child !== null)
      ? { all: children }
      : null;
  }
  if (Array.isArray(value.any)) {
    const children = value.any.map(parseConditions);
    return children.every((child): child is ConditionNode => child !== null)
      ? { any: children }
      : null;
  }
  if (value.not !== undefined) {
    const child = parseConditions(value.not);
    return child === null ? null : { not: child };
  }

  if (typeof value.field === "string" && isConditionOp(value.op)) {
    return { field: value.field, op: value.op, value: value.value };
  }
  return null;
}

export function parseActions(value: unknown): Action[] | null {
  if (!Array.isArray(value)) return null;
  const out: Action[] = [];

  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const type = entry.type;
    if (typeof type !== "string" || !(ACTION_TYPES as string[]).includes(type)) return null;

    switch (type) {
      case "assign": {
        const strategy = entry.strategy;
        if (strategy !== "round-robin" && strategy !== "least-loaded" && strategy !== "named") return null;
        if (strategy === "named" && typeof entry.staffId !== "string") return null;
        out.push({
          type: "assign",
          strategy,
          staffId: typeof entry.staffId === "string" ? entry.staffId : undefined,
        });
        break;
      }
      case "notify": {
        if (typeof entry.title !== "string" || !entry.title) return null;
        const priority = entry.priority === "urgent" ? "urgent" : "normal";
        out.push({
          type: "notify",
          title: entry.title,
          body: typeof entry.body === "string" ? entry.body : undefined,
          staffId: typeof entry.staffId === "string" ? entry.staffId : undefined,
          priority,
        });
        break;
      }
      case "email": {
        if (typeof entry.templateKey !== "string" || !entry.templateKey) return null;
        const to = entry.to === "staff" ? "staff" : "subject";
        const throttle = entry.throttleMinutes === undefined ? 0 : Number(entry.throttleMinutes);
        if (!Number.isFinite(throttle) || throttle < 0) return null;
        out.push({
          type: "email",
          to,
          templateKey: entry.templateKey,
          staffId: typeof entry.staffId === "string" ? entry.staffId : undefined,
          ...(throttle > 0 ? { throttleMinutes: Math.floor(throttle) } : {}),
        });
        break;
      }
      case "set-field": {
        if (typeof entry.field !== "string" || !entry.field) return null;
        out.push({ type: "set-field", field: entry.field, value: entry.value });
        break;
      }
      case "create-job": {
        if (typeof entry.jobType !== "string" || !entry.jobType) return null;
        if (typeof entry.title !== "string" || !entry.title) return null;
        const dueInMinutes = Number(entry.dueInMinutes);
        out.push({
          type: "create-job",
          jobType: entry.jobType,
          title: entry.title,
          dueInMinutes: Number.isFinite(dueInMinutes) ? dueInMinutes : undefined,
          assigneeId: typeof entry.assigneeId === "string" ? entry.assigneeId : undefined,
        });
        break;
      }
      case "webhook": {
        if (typeof entry.url !== "string" || !/^https:\/\//i.test(entry.url)) return null;
        out.push({
          type: "webhook",
          url: entry.url,
          payload: isRecord(entry.payload) ? entry.payload : undefined,
        });
        break;
      }
      case "wait": {
        const minutes = Number(entry.minutes);
        if (!Number.isFinite(minutes) || minutes < 0) return null;
        out.push({ type: "wait", minutes: Math.floor(minutes) });
        break;
      }
      default:
        return null;
    }
  }
  return out;
}

/**
 * Narrow a whole rule row, or refuse it.
 *
 * Returning `null` rather than throwing: the scheduler sweeps every enabled
 * rule, and one malformed row must not stop the other six from running.
 */
export function parseRule(row: {
  id: string;
  name: string;
  trigger: unknown;
  conditions: unknown;
  actions: unknown;
  enabled: boolean;
  dryRun: boolean;
  hourlyCeiling: number;
}): ParsedRule | null {
  const trigger = parseTrigger(row.trigger);
  const conditions = parseConditions(row.conditions);
  const parsed = parseActions(row.actions);
  if (!trigger || conditions === null || parsed === null) return null;

  /**
   * A campaign emails each address once, ever.
   *
   * A campaign is a schedule rule built from a saved view, and every sweep
   * re-matches the same people: without this, an hourly campaign re-mailed its
   * whole audience every hour, bounded only by the 15-a-day per-recipient
   * ceiling. Applied here, where every caller narrows a rule, so campaigns
   * created before the email action carried a throttle are covered too.
   */
  const actions = isCampaignTrigger(row.trigger)
    ? parsed.map((action) =>
        action.type === "email" && !action.throttleMinutes ? { ...action, throttleMinutes: SEND_ONCE } : action,
      )
    : parsed;

  return {
    id: row.id,
    name: row.name,
    trigger,
    conditions,
    actions,
    enabled: row.enabled,
    dryRun: row.dryRun,
    hourlyCeiling: row.hourlyCeiling,
  };
}

/**
 * A throttle no gap can satisfy: the rule emails an address at most once.
 * Never stored (Json has no Infinity); `parseRule` applies it on read.
 */
export const SEND_ONCE = Number.MAX_SAFE_INTEGER;

/**
 * Was this rule built as a scheduled campaign?
 *
 * `createCampaignAction` stores the saved view's id inside the schedule
 * trigger. `parseTrigger` drops it, so this reads the raw column.
 */
export function isCampaignTrigger(trigger: unknown): boolean {
  return isRecord(trigger) && trigger.kind === "schedule" && typeof trigger.viewId === "string" && trigger.viewId !== "";
}

/* -------------------------------------------------------------------------- */
/* Constants the rest of the engine shares                                    */
/* -------------------------------------------------------------------------- */

/**
 * A rule whose action re-triggers itself is stopped at this depth.
 *
 * Three, from the spec. Two is too tight — a legitimate chain (a rule creates
 * a job, a job rule notifies) is two hops — and anything higher lets a genuine
 * loop do real damage before it is caught.
 */
export const MAX_HOPS = 3;

/** The `SiteSetting` key holding the global kill switch. */
export const KILL_SWITCH_KEY = "automation.killSwitch";

/**
 * The header a `webhook` action sends with its run id.
 *
 * When the webhook lands back on this site (an operator pointing it at the
 * contact form is the realistic case), the receiving route forwards the id as
 * the new event's `parentRunId`. Without it every re-entry started at hop 0
 * and the 3-hop guard could never see the loop.
 */
export const AUTOMATION_PARENT_HEADER = "x-automation-parent";

/**
 * A forwarded parent id, or null.
 *
 * The header arrives on a public endpoint, so anybody can send it. The worst
 * a forged value does is make that one submission's rules start deeper in a
 * chain, which only ever stops automation early; the shape check keeps junk
 * out of the column.
 */
export function parentRunIdFrom(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return /^[A-Za-z0-9_-]{8,64}$/.test(trimmed) ? trimmed : null;
}

/**
 * The events something in the app actually raises (via `emitEvent` in
 * `./emit.ts`). A rule listening for any other event can be saved but never
 * runs, and the console says so.
 */
export const WIRED_EVENTS: readonly string[] = ["payment.failed", "package.low_balance", "lead.created"];

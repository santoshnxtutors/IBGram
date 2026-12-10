"use client";

import { useMemo, useState, useTransition } from "react";

import type { Action, ConditionOp, SubjectType, Trigger } from "@/lib/automation/types";

import {
  createRuleAction,
  deleteRuleAction,
  seedStarterRulesAction,
  setKillSwitchAction,
  setRuleDryRunAction,
  setRuleEnabledAction,
  testRuleAction,
  updateRuleAction,
  type RuleActionResult,
  type RuleTestResult,
} from "../_lib/rule-actions";
import {
  ACTION_OPTIONS,
  ASSIGN_STRATEGIES,
  OPERATORS,
  RULE_LIMITS,
  SCHEDULE_INTERVALS,
  SUBJECT_FIELDS,
  SUBJECT_OPTIONS,
  SUGGESTED_EVENTS,
  TRIGGER_KINDS,
  describeRule,
  isMoneyField,
} from "../_lib/rule-options";

/**
 * The visual rule builder: trigger, then conditions, then actions.
 *
 * Form-based and drag-free, on purpose — a rule is read far more often than it
 * is written, and a drag surface optimises the rarer act. What makes it
 * reviewable instead is the sentence at the top of the editor, which is
 * regenerated from this component's own state on every keystroke by the same
 * `describeRule` the table uses on stored rules. An operator who can read the
 * sentence does not have to be able to read an and/or tree.
 *
 * Two deliberate limits are worth knowing about before changing anything here.
 *
 * The condition editor draws exactly two levels: tests joined by one and/or,
 * optionally grouped one deep. That covers every starter rule but the day-3 /
 * day-7 nudge, which is three deep. Opening a rule the editor cannot draw does
 * NOT flatten it — `readConditions` refuses, and the draft carries the stored
 * tree through untouched so that saving a renamed rule cannot quietly rewrite
 * what it matches. Silently flattening it would have changed the meaning of a
 * live rule during an edit that looked cosmetic.
 *
 * Testing runs the SAVED rule, not the draft, because `testRuleAction` takes a
 * rule id. So an unsaved editor says so rather than testing something else and
 * reporting it as this rule's behaviour.
 */

/* -------------------------------------------------------------------------- */
/* Styles — matching RoutingForms, which this surface is a sibling of         */
/* -------------------------------------------------------------------------- */

const FIELD: React.CSSProperties = {
  height: "36px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "0 10px",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const BUTTON: React.CSSProperties = {
  height: "36px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
};

const GHOST: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  border: "1px solid var(--ac-line-strong)",
};

/**
 * A condition test: field, test and value in their own auto-fit grid, then the ×.
 *
 * They were four fixed-minimum tracks of one grid — 470px with the gaps — which
 * pushed a 360px phone 152px sideways. Now the inputs share a line where they
 * fit and stack where they do not (`min(100%, …)` lets a lone column narrow
 * further still), and the × stays beside them instead of wrapping onto a line
 * of its own.
 */
const ROW: React.CSSProperties = { display: "flex", gap: "8px", alignItems: "flex-end" };

const ROW_INPUTS: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: "grid",
  gap: "8px",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 130px), 1fr))",
  alignItems: "end",
};

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginTop: "16px",
      }}
    >
      <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>{title}</h3>
      {hint && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>{hint}</p>
      )}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: RuleActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

/* -------------------------------------------------------------------------- */
/* The draft                                                                  */
/* -------------------------------------------------------------------------- */

type LeafDraft = { field: string; op: ConditionOp; value: string };
type GroupDraft = { combinator: "all" | "any"; leaves: LeafDraft[] };

/**
 * Every action's fields on one object, with only the relevant ones rendered.
 *
 * A discriminated union per action type would be truer to `Action`, and would
 * also throw away what the operator typed every time they changed the type in
 * the dropdown — including the title they had just written for a notification
 * they meant to make urgent. One flat draft keeps that text; `toActions` writes
 * out only the keys the chosen type uses, so nothing extra reaches the engine.
 */
type ActionDraft = {
  type: Action["type"];
  strategy: "round-robin" | "least-loaded" | "named";
  staffId: string;
  title: string;
  body: string;
  priority: "normal" | "urgent";
  to: "subject" | "staff";
  templateKey: string;
  field: string;
  value: string;
  jobType: string;
  dueInMinutes: string;
  url: string;
  minutes: string;
};

type Draft = {
  /** Empty for a rule that has not been saved yet. */
  id: string;
  name: string;
  hourlyCeiling: string;
  triggerKind: Trigger["kind"];
  event: string;
  everyMinutes: string;
  subject: SubjectType;
  combinator: "all" | "any";
  groups: GroupDraft[];
  /**
   * The stored condition tree, when it is deeper than this editor can draw.
   * Non-null means the condition section is read-only and this value is saved
   * back exactly as it came.
   */
  rawConditions: unknown;
  actions: ActionDraft[];
};

export type RuleSummary = {
  id: string;
  name: string;
  hourlyCeiling: number;
  enabled: boolean;
  dryRun: boolean;
  trigger: unknown;
  conditions: unknown;
  actions: unknown;
};

function emptyAction(): ActionDraft {
  return {
    type: "notify",
    strategy: "round-robin",
    staffId: "",
    title: "",
    body: "",
    priority: "normal",
    to: "subject",
    templateKey: "",
    field: "",
    value: "",
    jobType: "call",
    dueInMinutes: "",
    url: "",
    minutes: "15",
  };
}

function emptyDraft(): Draft {
  return {
    id: "",
    name: "",
    hourlyCeiling: "100",
    triggerKind: "schedule",
    event: "",
    everyMinutes: "60",
    subject: "Lead",
    combinator: "all",
    groups: [{ combinator: "all", leaves: [{ field: "", op: "eq", value: "" }] }],
    rawConditions: null,
    actions: [emptyAction()],
  };
}

/* -------------------------------------------------------------------------- */
/* Draft -> engine shapes                                                     */
/* -------------------------------------------------------------------------- */

/**
 * A typed literal out of typed text.
 *
 * `true`, `false` and anything numeric stop being strings here, because a
 * condition compares a column to a literal and `"5000" > 5000` is false
 * against a numeric column — a rule that silently matches nothing. The sentence
 * quotes strings and leaves numbers bare precisely so this inference is visible
 * before the rule is saved.
 */
function coerce(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return trimmed;
}

function arityOf(op: ConditionOp) {
  return OPERATORS.find((candidate) => candidate.value === op)?.arity ?? "one";
}

function toLeaf(leaf: LeafDraft): Record<string, unknown> {
  const arity = arityOf(leaf.op);
  // `is-set` and `is-empty` carry no value at all. Writing one would be stored
  // and then ignored, which reads as a test on a value that is not being made.
  if (arity === "none") return { field: leaf.field.trim(), op: leaf.op };
  if (arity === "list") {
    return {
      field: leaf.field.trim(),
      op: leaf.op,
      value: leaf.value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== "")
        .map(coerce),
    };
  }
  if (arity === "minutes") {
    return { field: leaf.field.trim(), op: leaf.op, value: Number(leaf.value) };
  }
  return { field: leaf.field.trim(), op: leaf.op, value: coerce(leaf.value) };
}

/**
 * The condition tree, built from the groups.
 *
 * A group holding one test serialises as that test rather than as a
 * single-child `all`, and a single group becomes the whole tree. Both keep the
 * stored Json as small as what the operator actually expressed, which is what
 * makes it readable in `psql` and round-trippable by `readConditions`.
 */
function toConditions(draft: Draft): unknown {
  if (draft.rawConditions !== null) return draft.rawConditions;

  const groups = draft.groups
    .map((group) => {
      const leaves = group.leaves.filter((leaf) => leaf.field.trim() !== "").map(toLeaf);
      if (leaves.length === 0) return null;
      if (leaves.length === 1) return leaves[0]!;
      return { [group.combinator]: leaves } as Record<string, unknown>;
    })
    .filter((group): group is Record<string, unknown> => group !== null);

  if (groups.length === 0) return {};
  if (groups.length === 1) return groups[0]!;
  return { [draft.combinator]: groups };
}

function toTrigger(draft: Draft): unknown {
  if (draft.triggerKind === "event") return { kind: "event", event: draft.event.trim() };
  if (draft.triggerKind === "schedule") {
    return { kind: "schedule", everyMinutes: Number(draft.everyMinutes), subject: draft.subject };
  }
  return { kind: "condition", subject: draft.subject };
}

function toActions(draft: Draft): unknown[] {
  return draft.actions.map((action) => {
    switch (action.type) {
      case "assign":
        return {
          type: "assign",
          strategy: action.strategy,
          ...(action.strategy === "named" ? { staffId: action.staffId } : {}),
        };
      case "notify":
        return {
          type: "notify",
          title: action.title.trim(),
          body: action.body.trim() || undefined,
          priority: action.priority,
          ...(action.staffId ? { staffId: action.staffId } : {}),
        };
      case "email":
        return {
          type: "email",
          to: action.to,
          templateKey: action.templateKey.trim(),
          ...(action.to === "staff" && action.staffId ? { staffId: action.staffId } : {}),
        };
      case "set-field":
        return { type: "set-field", field: action.field.trim(), value: coerce(action.value) };
      case "create-job":
        return {
          type: "create-job",
          jobType: action.jobType.trim(),
          title: action.title.trim(),
          ...(action.dueInMinutes.trim() ? { dueInMinutes: Number(action.dueInMinutes) } : {}),
          ...(action.staffId ? { assigneeId: action.staffId } : {}),
        };
      case "webhook":
        return { type: "webhook", url: action.url.trim() };
      case "wait":
        return { type: "wait", minutes: Number(action.minutes) };
      default:
        return { type: action.type };
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Engine shapes -> draft                                                     */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLeaf(node: unknown): LeafDraft | null {
  if (!isRecord(node)) return null;
  if (typeof node.field !== "string" || !node.field) return null;
  const op = OPERATORS.find((candidate) => candidate.value === node.op);
  if (!op) return null;

  const raw = node.value;
  const value = Array.isArray(raw)
    ? raw.map((entry) => String(entry)).join(", ")
    : raw === null || raw === undefined
      ? ""
      : String(raw);
  return { field: node.field, op: op.value, value };
}

/**
 * Read a stored tree into the two-level editor, or refuse.
 *
 * Refusing is the important half. This accepts only the grammar `toConditions`
 * produces — a leaf, one and/or of leaves, or one and/or whose children are
 * leaves and one-deep groups — so anything it returns is guaranteed to
 * serialise back to the same tree. A `not`, a third level or an unrecognised
 * shape returns `null`, and the caller then keeps the original Json rather than
 * drawing an approximation of it that would be saved as the real thing.
 */
function readConditions(node: unknown): { combinator: "all" | "any"; groups: GroupDraft[] } | null {
  if (node === null || node === undefined) return { combinator: "all", groups: [] };
  if (!isRecord(node)) return null;
  if (Object.keys(node).length === 0) return { combinator: "all", groups: [] };

  const leaf = readLeaf(node);
  if (leaf) return { combinator: "all", groups: [{ combinator: "all", leaves: [leaf] }] };

  for (const outer of ["all", "any"] as const) {
    const children = node[outer];
    if (!Array.isArray(children)) continue;

    const groups: GroupDraft[] = [];
    for (const child of children) {
      const childLeaf = readLeaf(child);
      if (childLeaf) {
        groups.push({ combinator: "all", leaves: [childLeaf] });
        continue;
      }
      if (!isRecord(child)) return null;

      let nested: GroupDraft | null = null;
      for (const inner of ["all", "any"] as const) {
        const grandchildren = child[inner];
        if (!Array.isArray(grandchildren)) continue;
        const leaves = grandchildren.map(readLeaf);
        if (!leaves.every((entry): entry is LeafDraft => entry !== null)) return null;
        nested = { combinator: inner, leaves };
        break;
      }
      if (!nested) return null;
      groups.push(nested);
    }
    return { combinator: outer, groups };
  }
  return null;
}

function readAction(node: unknown): ActionDraft {
  const draft = emptyAction();
  if (!isRecord(node)) return draft;
  const type = ACTION_OPTIONS.find((option) => option.value === node.type);
  if (type) draft.type = type.value;

  if (node.strategy === "named" || node.strategy === "least-loaded" || node.strategy === "round-robin") {
    draft.strategy = node.strategy;
  }
  if (typeof node.staffId === "string") draft.staffId = node.staffId;
  if (typeof node.assigneeId === "string") draft.staffId = node.assigneeId;
  if (typeof node.title === "string") draft.title = node.title;
  if (typeof node.body === "string") draft.body = node.body;
  if (node.priority === "urgent") draft.priority = "urgent";
  if (node.to === "staff") draft.to = "staff";
  if (typeof node.templateKey === "string") draft.templateKey = node.templateKey;
  if (typeof node.field === "string") draft.field = node.field;
  if (node.value !== undefined && node.value !== null) draft.value = String(node.value);
  if (typeof node.jobType === "string") draft.jobType = node.jobType;
  if (node.dueInMinutes !== undefined && node.dueInMinutes !== null) {
    draft.dueInMinutes = String(node.dueInMinutes);
  }
  if (typeof node.url === "string") draft.url = node.url;
  if (node.minutes !== undefined && node.minutes !== null) draft.minutes = String(node.minutes);
  return draft;
}

function draftOf(rule: RuleSummary): Draft {
  const base = emptyDraft();
  const trigger = isRecord(rule.trigger) ? rule.trigger : {};
  const tree = readConditions(rule.conditions);

  return {
    ...base,
    id: rule.id,
    name: rule.name,
    hourlyCeiling: String(rule.hourlyCeiling),
    triggerKind:
      trigger.kind === "event" || trigger.kind === "schedule" || trigger.kind === "condition"
        ? trigger.kind
        : base.triggerKind,
    event: typeof trigger.event === "string" ? trigger.event : "",
    everyMinutes:
      typeof trigger.everyMinutes === "number" ? String(trigger.everyMinutes) : base.everyMinutes,
    subject: SUBJECT_OPTIONS.some((option) => option.value === trigger.subject)
      ? (trigger.subject as SubjectType)
      : base.subject,
    combinator: tree ? tree.combinator : "all",
    groups: tree && tree.groups.length > 0 ? tree.groups : base.groups,
    rawConditions: tree ? null : rule.conditions,
    actions: Array.isArray(rule.actions) && rule.actions.length > 0
      ? rule.actions.map(readAction)
      : [emptyAction()],
  };
}

/* -------------------------------------------------------------------------- */
/* The kill switch                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The stop button, and the state it is in.
 *
 * Rendered at the top of the page and loud when it is on, because every rule
 * below it is inert while it is — and a halted engine that looks normal is a
 * day of "why did nothing fire?" A reason is required in both directions, so
 * the trail reads as a pair: who stopped it, then who judged it safe to resume.
 */
export function KillSwitchPanel({ on, reason, since }: { on: boolean; reason: string | null; since: string | null }) {
  const [result, setResult] = useState<RuleActionResult | null>(null);
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();

  return (
    <div
      style={{
        border: `1px solid ${on ? "var(--ac-danger)" : "var(--ac-line)"}`,
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginBottom: "24px",
      }}
    >
      <p style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: on ? "var(--ac-danger)" : "var(--ac-ink)" }}>
        {on ? "Automation is halted" : "Automation is running"}
      </p>
      <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "2px" }}>
        {on
          ? `Every rule records a killed run and takes no action${since ? `, since ${since}` : ""}.${reason ? ` Reason given: "${reason}".` : ""}`
          : "The kill switch stops every rule at once without touching which ones are enabled, so turning it off puts them all back exactly as they were."}
      </p>

      <form
        action={() => {
          startTransition(async () => {
            const next = await setKillSwitchAction(!on, text);
            setResult(next);
            if (next.ok) setText("");
          });
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "12px" }}
      >
        <div style={{ flex: "1 1 280px", minWidth: "200px" }}>
          <label style={LABEL} htmlFor="kill-reason">
            Why ({RULE_LIMITS.reasonMin} characters or more — it goes on the audit row)
          </label>
          <input
            id="kill-reason"
            value={text}
            onChange={(event) => setText(event.target.value)}
            style={FIELD}
            placeholder={on ? "The gateway incident is over" : "Rules are mailing the wrong people"}
          />
        </div>
        <button
          type="submit"
          disabled={pending || text.trim().length < RULE_LIMITS.reasonMin}
          style={{
            ...BUTTON,
            background: on ? "var(--ac-green-600)" : "var(--ac-danger)",
            opacity: pending || text.trim().length < RULE_LIMITS.reasonMin ? 0.5 : 1,
          }}
        >
          {pending ? "Working…" : on ? "Resume automation" : "Halt all automation"}
        </button>
      </form>
      <Notice result={result} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* The builder                                                                */
/* -------------------------------------------------------------------------- */

export function RuleBuilder({
  rules,
  staff,
  showMoney,
}: {
  rules: RuleSummary[];
  staff: Array<{ id: string; label: string }>;
  /** False without money.view: money fields are not suggested, and the server refuses a test on one. */
  showMoney: boolean;
}) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saveResult, setSaveResult] = useState<RuleActionResult | null>(null);
  const [controlResult, setControlResult] = useState<RuleActionResult | null>(null);
  const [test, setTest] = useState<RuleTestResult | null>(null);
  const [subjectId, setSubjectId] = useState("");
  const [testSubject, setTestSubject] = useState<SubjectType>("Lead");
  const [operation, setOperation] = useState("dry-run");
  const [controlId, setControlId] = useState("");
  const [controlReason, setControlReason] = useState("");
  const [pending, startTransition] = useTransition();

  const patch = (changes: Partial<Draft>) => setDraft((current) => ({ ...current, ...changes }));

  /**
   * The sentence, derived from the live draft on every render.
   *
   * This is the whole reason the draft serialises through `toTrigger` /
   * `toConditions` / `toActions` before it is shown: the sentence describes the
   * JSON that would be SAVED, not the form state that produced it. A preview
   * generated from the state directly would read correctly while the rule it
   * wrote did something else.
   */
  const sentence = useMemo(
    () => describeRule(toTrigger(draft), toConditions(draft), toActions(draft)),
    [draft],
  );

  const fields = SUBJECT_FIELDS[draft.subject].filter((field) => showMoney || !isMoneyField(field, draft.subject));
  const editing = rules.find((rule) => rule.id === draft.id) ?? null;

  const save = () => {
    const input = {
      name: draft.name,
      hourlyCeiling: Number(draft.hourlyCeiling),
      trigger: toTrigger(draft),
      conditions: toConditions(draft),
      actions: toActions(draft),
    };
    startTransition(async () => {
      const result = draft.id ? await updateRuleAction(draft.id, input) : await createRuleAction(input);
      setSaveResult(result);
    });
  };

  const runControl = () => {
    startTransition(async () => {
      if (!controlId) {
        setControlResult({ ok: false, error: "Choose a rule." });
        return;
      }
      let result: RuleActionResult;
      if (operation === "enable") result = await setRuleEnabledAction(controlId, true);
      else if (operation === "disable") result = await setRuleEnabledAction(controlId, false);
      else if (operation === "dry-run") result = await setRuleDryRunAction(controlId, true);
      else if (operation === "go-live") result = await setRuleDryRunAction(controlId, false, controlReason);
      else result = await deleteRuleAction(controlId, controlReason);
      setControlResult(result);
      if (result.ok) setControlReason("");
    });
  };

  const needsReason = operation === "go-live" || operation === "delete";

  return (
    <>
      <Card
        title={draft.id ? `Editing "${editing?.name ?? draft.name}"` : "Build a rule"}
        hint="A new rule is saved enabled and in dry run. Read a few of its traces in the runs log, then take it live from the controls below."
      >
        {/* The sentence sits above every input, not below them: it is the thing
            an operator is meant to read before saving, and under the form it
            would be the thing they scroll past. */}
        <p
          style={{
            border: "1px solid var(--ac-line-strong)",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-azure-50)",
            padding: "12px 14px",
            fontSize: "var(--ac-text-base)",
            lineHeight: 1.5,
            color: "var(--ac-ink)",
            fontWeight: 600,
          }}
        >
          {sentence}
        </p>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
          <select aria-label="Rule to edit"
            style={{ ...FIELD, width: "auto", minWidth: "220px" }}
            value={draft.id}
            onChange={(event) => {
              const next = rules.find((rule) => rule.id === event.target.value);
              setDraft(next ? draftOf(next) : emptyDraft());
              setSaveResult(null);
              setTest(null);
            }}
          >
            <option value="">New rule…</option>
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name}
              </option>
            ))}
          </select>
          {draft.id !== "" && (
            <button
              type="button"
              style={GHOST}
              onClick={() => {
                setDraft(emptyDraft());
                setSaveResult(null);
                setTest(null);
              }}
            >
              Start a new one
            </button>
          )}
        </div>

        {/* ---------------------------------------------------------------- */}
        <p style={{ ...LABEL, marginTop: "16px" }}>1 · Name it, and bound it</p>
        <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <div>
            <label style={LABEL} htmlFor="rule-name">
              Name
            </label>
            <input
              id="rule-name"
              style={FIELD}
              value={draft.name}
              maxLength={RULE_LIMITS.nameMax}
              onChange={(event) => patch({ name: event.target.value })}
              placeholder="Unanswered lead — escalate at 2 hours"
            />
          </div>
          <div>
            <label style={LABEL} htmlFor="rule-ceiling">
              Runs allowed per hour
            </label>
            <input
              id="rule-ceiling"
              type="number"
              min={RULE_LIMITS.ceilingMin}
              max={RULE_LIMITS.ceilingMax}
              style={FIELD}
              value={draft.hourlyCeiling}
              onChange={(event) => patch({ hourlyCeiling: event.target.value })}
            />
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
              Counts every run, including the ones that match nothing. Crossing it disables the rule.
            </p>
          </div>
        </div>

        {/* ---------------------------------------------------------------- */}
        <p style={{ ...LABEL, marginTop: "16px" }}>2 · When does it run?</p>
        <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <div>
            <label style={LABEL} htmlFor="rule-trigger">
              Trigger
            </label>
            <select
              id="rule-trigger"
              style={FIELD}
              value={draft.triggerKind}
              onChange={(event) => patch({ triggerKind: event.target.value as Trigger["kind"] })}
            >
              {TRIGGER_KINDS.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label}
                </option>
              ))}
            </select>
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
              {TRIGGER_KINDS.find((kind) => kind.value === draft.triggerKind)?.detail}
            </p>
          </div>

          {draft.triggerKind === "event" ? (
            <div>
              <label style={LABEL} htmlFor="rule-event">
                Event key
              </label>
              <input
                id="rule-event"
                style={FIELD}
                list="rule-event-keys"
                value={draft.event}
                onChange={(event) => patch({ event: event.target.value })}
                placeholder="payment.failed"
              />
              <datalist id="rule-event-keys">
                {SUGGESTED_EVENTS.map((key) => (
                  <option key={key} value={key} />
                ))}
              </datalist>
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
                Must match the key the app raises exactly. A key nothing raises is a rule that never fires.
              </p>
            </div>
          ) : (
            <div>
              <label style={LABEL} htmlFor="rule-subject">
                Record type
              </label>
              <select
                id="rule-subject"
                style={FIELD}
                value={draft.subject}
                onChange={(event) => patch({ subject: event.target.value as SubjectType })}
              >
                {SUBJECT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {draft.triggerKind === "schedule" && (
            <div>
              <label style={LABEL} htmlFor="rule-interval">
                How often
              </label>
              <select
                id="rule-interval"
                style={FIELD}
                value={draft.everyMinutes}
                onChange={(event) => patch({ everyMinutes: event.target.value })}
              >
                {SCHEDULE_INTERVALS.map((interval) => (
                  <option key={interval.value} value={String(interval.value)}>
                    {interval.label}
                  </option>
                ))}
                {!SCHEDULE_INTERVALS.some((interval) => String(interval.value) === draft.everyMinutes) && (
                  // A stored rule may use an interval this list does not offer
                  // (the starter set has a 15-minute and a daily sweep). Without
                  // this the select would silently snap it to the first option
                  // and saving would change the schedule.
                  <option value={draft.everyMinutes}>{`Every ${draft.everyMinutes} minutes`}</option>
                )}
              </select>
            </div>
          )}
        </div>

        {/* ---------------------------------------------------------------- */}
        <p style={{ ...LABEL, marginTop: "16px" }}>3 · Which records?</p>
        {draft.rawConditions !== null ? (
          <p
            style={{
              border: "1px solid var(--ac-line-strong)",
              borderRadius: "var(--ac-radius-sm)",
              padding: "10px 12px",
              fontSize: "var(--ac-text-sm)",
              color: "var(--ac-ink-2)",
            }}
          >
            This rule&apos;s conditions are nested deeper than this editor draws, so they are shown in the
            sentence above and saved back unchanged. Everything else on this form can still be edited. To
            restructure the conditions,{" "}
            <button
              type="button"
              onClick={() => patch({ rawConditions: null })}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                color: "var(--ac-danger)",
                fontWeight: 600,
                cursor: "pointer",
                fontSize: "var(--ac-text-sm)",
              }}
            >
              start them again from scratch
            </button>
            {" "}— which replaces them entirely.
          </p>
        ) : (
          <>
            {draft.groups.length > 1 && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>Groups must</span>
                <select
                  style={{ ...FIELD, width: "auto" }}
                  value={draft.combinator}
                  onChange={(event) => patch({ combinator: event.target.value as "all" | "any" })}
                  aria-label="How the groups combine"
                >
                  <option value="all">all match</option>
                  <option value="any">any match</option>
                </select>
              </div>
            )}

            {draft.groups.map((group, groupIndex) => (
              <div
                key={groupIndex}
                style={{
                  border: "1px solid var(--ac-line)",
                  borderRadius: "var(--ac-radius-sm)",
                  padding: "12px",
                  marginBottom: "10px",
                }}
              >
                {group.leaves.length > 1 && (
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                    <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>Tests must</span>
                    <select
                      style={{ ...FIELD, width: "auto" }}
                      value={group.combinator}
                      onChange={(event) => {
                        const groups = [...draft.groups];
                        groups[groupIndex] = {
                          ...group,
                          combinator: event.target.value as "all" | "any",
                        };
                        patch({ groups });
                      }}
                      aria-label={`How the tests in group ${groupIndex + 1} combine`}
                    >
                      <option value="all">all match</option>
                      <option value="any">any match</option>
                    </select>
                  </div>
                )}

                {group.leaves.map((leaf, leafIndex) => {
                  const arity = arityOf(leaf.op);
                  const setLeaf = (changes: Partial<LeafDraft>) => {
                    const groups = [...draft.groups];
                    const leaves = [...group.leaves];
                    leaves[leafIndex] = { ...leaf, ...changes };
                    groups[groupIndex] = { ...group, leaves };
                    patch({ groups });
                  };

                  return (
                    <div key={leafIndex} style={{ ...ROW, marginBottom: "8px" }}>
                      <div style={ROW_INPUTS}>
                        <input
                          style={FIELD}
                          list={`fields-${draft.subject}`}
                          value={leaf.field}
                          onChange={(event) => setLeaf({ field: event.target.value })}
                          placeholder="Field"
                          aria-label="Field"
                        />
                        <select
                          style={FIELD}
                          value={leaf.op}
                          onChange={(event) => setLeaf({ op: event.target.value as ConditionOp })}
                          aria-label="Test"
                        >
                          {OPERATORS.map((operator) => (
                            <option key={operator.value} value={operator.value}>
                              {operator.label}
                            </option>
                          ))}
                        </select>
                        {arity === "none" ? (
                          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", paddingBottom: "10px" }}>
                            no value needed
                          </span>
                        ) : (
                          <input
                            style={FIELD}
                            type={arity === "minutes" ? "number" : "text"}
                            value={leaf.value}
                            onChange={(event) => setLeaf({ value: event.target.value })}
                            placeholder={
                              arity === "list" ? "a, b, c" : arity === "minutes" ? "minutes" : "Value"
                            }
                            aria-label="Value"
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        style={{ ...GHOST, padding: "0", width: "36px" }}
                        aria-label="Remove this test"
                        onClick={() => {
                          const groups = [...draft.groups];
                          const leaves = group.leaves.filter((_, index) => index !== leafIndex);
                          if (leaves.length === 0) patch({ groups: groups.filter((_, i) => i !== groupIndex) });
                          else {
                            groups[groupIndex] = { ...group, leaves };
                            patch({ groups });
                          }
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  style={{ ...GHOST, height: "30px", fontSize: "var(--ac-text-xs)" }}
                  disabled={group.leaves.length >= RULE_LIMITS.maxLeaves}
                  onClick={() => {
                    const groups = [...draft.groups];
                    groups[groupIndex] = {
                      ...group,
                      leaves: [...group.leaves, { field: "", op: "eq", value: "" }],
                    };
                    patch({ groups });
                  }}
                >
                  Add a test
                </button>
              </div>
            ))}

            <datalist id={`fields-${draft.subject}`}>
              {fields.map((field) => (
                <option key={field} value={field} />
              ))}
            </datalist>

            <button
              type="button"
              style={{ ...GHOST, height: "30px", fontSize: "var(--ac-text-xs)" }}
              onClick={() =>
                patch({
                  groups: [...draft.groups, { combinator: "all", leaves: [{ field: "", op: "eq", value: "" }] }],
                })
              }
            >
              Add a group
            </button>
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "6px" }}>
              No tests at all means every record matches. On a scheduled rule, give a window an upper bound
              too — &quot;older than 120 minutes&quot; alone matches the same record on every sweep, forever.
            </p>
          </>
        )}

        {/* ---------------------------------------------------------------- */}
        <p style={{ ...LABEL, marginTop: "16px" }}>4 · What does it do?</p>
        {draft.actions.map((action, actionIndex) => {
          const setAction = (changes: Partial<ActionDraft>) => {
            const actions = [...draft.actions];
            actions[actionIndex] = { ...action, ...changes };
            patch({ actions });
          };

          return (
            <div
              key={actionIndex}
              style={{
                border: "1px solid var(--ac-line)",
                borderRadius: "var(--ac-radius-sm)",
                padding: "12px",
                marginBottom: "10px",
                display: "grid",
                gap: "10px",
                gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                alignItems: "end",
              }}
            >
              <div>
                <label style={LABEL}>Step {actionIndex + 1}</label>
                <select
                  style={FIELD}
                  value={action.type}
                  onChange={(event) => setAction({ type: event.target.value as Action["type"] })}
                  aria-label={`Action ${actionIndex + 1}`}
                >
                  {ACTION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              {action.type === "assign" && (
                <>
                  <div>
                    <label style={LABEL}>How</label>
                    <select aria-label="How"
                      style={FIELD}
                      value={action.strategy}
                      onChange={(event) =>
                        setAction({ strategy: event.target.value as ActionDraft["strategy"] })
                      }
                    >
                      {ASSIGN_STRATEGIES.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {action.strategy === "named" && (
                    <div>
                      <label style={LABEL}>Who</label>
                      <select aria-label="Who"
                        style={FIELD}
                        value={action.staffId}
                        onChange={(event) => setAction({ staffId: event.target.value })}
                      >
                        <option value="">Choose…</option>
                        {staff.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              )}

              {action.type === "notify" && (
                <>
                  <div>
                    <label style={LABEL}>Title</label>
                    <input aria-label="Title"
                      style={FIELD}
                      value={action.title}
                      onChange={(event) => setAction({ title: event.target.value })}
                      placeholder="Lead unanswered for two hours"
                    />
                  </div>
                  <div>
                    <label style={LABEL}>Urgency</label>
                    <select aria-label="Urgency"
                      style={FIELD}
                      value={action.priority}
                      onChange={(event) =>
                        setAction({ priority: event.target.value as ActionDraft["priority"] })
                      }
                    >
                      <option value="normal">Normal</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </div>
                  <div>
                    <label style={LABEL}>Who (blank: the record&apos;s owner)</label>
                    <select aria-label="Who (blank: the record's owner)"
                      style={FIELD}
                      value={action.staffId}
                      onChange={(event) => setAction({ staffId: event.target.value })}
                    >
                      <option value="">The owner</option>
                      {staff.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <label style={LABEL}>Body</label>
                    <input aria-label="Body"
                      style={FIELD}
                      value={action.body}
                      onChange={(event) => setAction({ body: event.target.value })}
                      placeholder="What the person reading this should do about it."
                    />
                  </div>
                </>
              )}

              {action.type === "email" && (
                <>
                  <div>
                    <label style={LABEL}>To</label>
                    <select aria-label="To"
                      style={FIELD}
                      value={action.to}
                      onChange={(event) => setAction({ to: event.target.value as ActionDraft["to"] })}
                    >
                      <option value="subject">The person on the record</option>
                      <option value="staff">A member of staff</option>
                    </select>
                  </div>
                  <div>
                    <label style={LABEL}>Template key</label>
                    <input aria-label="Template key"
                      style={FIELD}
                      value={action.templateKey}
                      onChange={(event) => setAction({ templateKey: event.target.value })}
                      placeholder="demo.reminder"
                    />
                    <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
                      A template that does not exist makes this step inert — it logs and sends nothing.
                    </p>
                  </div>
                  {action.to === "staff" && (
                    <div>
                      <label style={LABEL}>Who</label>
                      <select aria-label="Who"
                        style={FIELD}
                        value={action.staffId}
                        onChange={(event) => setAction({ staffId: event.target.value })}
                      >
                        <option value="">The owner</option>
                        {staff.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              )}

              {action.type === "set-field" && (
                <>
                  <div>
                    <label style={LABEL}>Field</label>
                    <input aria-label="Field"
                      style={FIELD}
                      list={`fields-${draft.subject}`}
                      value={action.field}
                      onChange={(event) => setAction({ field: event.target.value })}
                      placeholder="status"
                    />
                  </div>
                  <div>
                    <label style={LABEL}>New value</label>
                    <input aria-label="New value"
                      style={FIELD}
                      value={action.value}
                      onChange={(event) => setAction({ value: event.target.value })}
                      placeholder="paused"
                    />
                  </div>
                </>
              )}

              {action.type === "create-job" && (
                <>
                  <div>
                    <label style={LABEL}>Job type</label>
                    <input aria-label="Job type"
                      style={FIELD}
                      value={action.jobType}
                      onChange={(event) => setAction({ jobType: event.target.value })}
                      placeholder="call"
                    />
                  </div>
                  <div>
                    <label style={LABEL}>Title</label>
                    <input aria-label="Title"
                      style={FIELD}
                      value={action.title}
                      onChange={(event) => setAction({ title: event.target.value })}
                      placeholder="Call back about a failed payment"
                    />
                  </div>
                  <div>
                    <label style={LABEL}>Due in (minutes)</label>
                    <input aria-label="Due in (minutes)"
                      style={FIELD}
                      type="number"
                      min={0}
                      value={action.dueInMinutes}
                      onChange={(event) => setAction({ dueInMinutes: event.target.value })}
                      placeholder="240"
                    />
                  </div>
                  <div>
                    <label style={LABEL}>Assign to</label>
                    <select aria-label="Assign to"
                      style={FIELD}
                      value={action.staffId}
                      onChange={(event) => setAction({ staffId: event.target.value })}
                    >
                      <option value="">Nobody yet</option>
                      {staff.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {action.type === "webhook" && (
                <div style={{ gridColumn: "1 / -1" }}>
                  <label style={LABEL}>URL (https only)</label>
                  <input aria-label="URL (https only)"
                    style={FIELD}
                    value={action.url}
                    onChange={(event) => setAction({ url: event.target.value })}
                    placeholder="https://example.com/hooks/ibgram"
                  />
                </div>
              )}

              {action.type === "wait" && (
                <div>
                  <label style={LABEL}>Minutes</label>
                  <input aria-label="Minutes"
                    style={FIELD}
                    type="number"
                    min={0}
                    value={action.minutes}
                    onChange={(event) => setAction({ minutes: event.target.value })}
                  />
                </div>
              )}

              {draft.actions.length > 1 && (
                <button
                  type="button"
                  style={{ ...GHOST, maxWidth: "110px" }}
                  onClick={() => patch({ actions: draft.actions.filter((_, i) => i !== actionIndex) })}
                >
                  Remove
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          style={{ ...GHOST, height: "30px", fontSize: "var(--ac-text-xs)" }}
          disabled={draft.actions.length >= RULE_LIMITS.maxActions}
          onClick={() => patch({ actions: [...draft.actions, emptyAction()] })}
        >
          Add a step
        </button>
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "6px" }}>
          Steps run in order and stop at the first failure, so put the state change before the message about
          it.
        </p>

        <div style={{ marginTop: "14px" }}>
          <button type="button" style={BUTTON} onClick={save} disabled={pending}>
            {pending ? "Saving…" : draft.id ? "Save changes" : "Save rule"}
          </button>
        </div>
        <Notice result={saveResult} />
      </Card>

      {/* ------------------------------------------------------------------ */}
      <Card
        title="Test it on one record"
        hint="Runs the saved rule against one record in dry run — even if the rule is live — and shows the step trace. Nothing is written to that record."
      >
        {draft.id === "" ? (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Save the rule first. A test runs what is stored, so testing an unsaved draft would report another
            rule&apos;s behaviour as this one&apos;s.
          </p>
        ) : (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}>
              {draft.triggerKind === "event" && (
                <div style={{ minWidth: "170px" }}>
                  <label style={LABEL} htmlFor="test-subject">
                    Record type
                  </label>
                  <select
                    id="test-subject"
                    style={FIELD}
                    value={testSubject}
                    onChange={(event) => setTestSubject(event.target.value as SubjectType)}
                  >
                    {SUBJECT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div style={{ flex: "1 1 260px", minWidth: "200px" }}>
                <label style={LABEL} htmlFor="test-id">
                  Record id
                </label>
                <input
                  id="test-id"
                  style={FIELD}
                  value={subjectId}
                  onChange={(event) => setSubjectId(event.target.value)}
                  placeholder="cl…"
                />
              </div>
              <button
                type="button"
                style={BUTTON}
                disabled={pending}
                onClick={() =>
                  startTransition(async () =>
                    setTest(await testRuleAction(draft.id, subjectId, testSubject)),
                  )
                }
              >
                {pending ? "Running…" : "Run the test"}
              </button>
            </div>

            {test && !test.ok && (
              <p role="status" style={{ marginTop: "10px", fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-danger)" }}>
                {test.error}
              </p>
            )}

            {test && test.ok && (
              <div style={{ marginTop: "12px" }}>
                <p
                  role="status"
                  style={{
                    fontSize: "var(--ac-text-sm)",
                    fontWeight: 600,
                    color: test.matched ? "var(--ac-ok)" : "var(--ac-ink-2)",
                  }}
                >
                  {test.sentence}
                  {test.error ? ` — ${test.error}` : ""}
                </p>
                {test.steps.length > 0 && (
                  <ol style={{ marginTop: "8px", paddingLeft: "18px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                    {test.steps.map((step) => (
                      <li key={step.index} style={{ marginTop: "4px" }}>
                        <strong style={{ color: "var(--ac-ink)" }}>{step.action}</strong> — {step.status}
                        {step.detail ? `: ${step.detail}` : ""}
                        {step.error ? ` — ${step.error}` : ""}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </>
        )}
      </Card>

      {/* ------------------------------------------------------------------ */}
      <Card
        title="Arm, stop or remove a rule"
        hint="Going live and deleting both need a written reason. Returning a rule to dry run, or switching it off, does not — a brake with a form in front of it does not get pulled in time."
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}>
          <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
            <label style={LABEL} htmlFor="control-rule">
              Rule
            </label>
            <select
              id="control-rule"
              style={FIELD}
              value={controlId}
              onChange={(event) => setControlId(event.target.value)}
            >
              <option value="">Choose…</option>
              {rules.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {`${rule.name} — ${rule.enabled ? (rule.dryRun ? "dry run" : "LIVE") : "off"}`}
                </option>
              ))}
            </select>
          </div>
          <div style={{ minWidth: "180px" }}>
            <label style={LABEL} htmlFor="control-op">
              Do what
            </label>
            <select
              id="control-op"
              style={FIELD}
              value={operation}
              onChange={(event) => setOperation(event.target.value)}
            >
              <option value="go-live">Take it live</option>
              <option value="dry-run">Return it to dry run</option>
              <option value="enable">Switch it on</option>
              <option value="disable">Switch it off</option>
              <option value="delete">Delete it, and its history</option>
            </select>
          </div>
          {needsReason && (
            <div style={{ flex: "1 1 260px", minWidth: "200px" }}>
              <label style={LABEL} htmlFor="control-reason">
                Why ({RULE_LIMITS.reasonMin}+ characters)
              </label>
              <input
                id="control-reason"
                style={FIELD}
                value={controlReason}
                onChange={(event) => setControlReason(event.target.value)}
                placeholder={
                  operation === "delete"
                    ? "Replaced by the combined reminder rule"
                    : "Dry-run traces reviewed, matches look right"
                }
              />
            </div>
          )}
          <button
            type="button"
            style={{
              ...BUTTON,
              background: operation === "delete" ? "var(--ac-danger)" : BUTTON.background,
            }}
            onClick={runControl}
            disabled={pending || (needsReason && controlReason.trim().length < RULE_LIMITS.reasonMin)}
          >
            {pending ? "Working…" : "Apply"}
          </button>
        </div>
        <Notice result={controlResult} />
      </Card>

      {/* ------------------------------------------------------------------ */}
      {rules.length < 7 && (
        <Card
          title="Install the starter set"
          hint="The seven rules from the plan, each enabled and in dry run. Rules whose names already exist are left exactly as they are, so your edits survive a second click."
        >
          <form
            action={() => {
              startTransition(async () => setControlResult(await seedStarterRulesAction()));
            }}
          >
            <button type="submit" style={GHOST} disabled={pending}>
              {pending ? "Installing…" : "Install the starter rules"}
            </button>
          </form>
        </Card>
      )}
    </>
  );
}

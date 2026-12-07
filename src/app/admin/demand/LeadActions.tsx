"use client";

import { useState, useTransition } from "react";

import {
  assignLeadAction,
  claimLeadAction,
  closeLeadAction,
  markRespondedAction,
  setStageAction,
  type LeadActionResult,
} from "../_lib/lead-actions";

/**
 * The controls that turn the demand desk from a report into a desk.
 *
 * Rendered per row, deliberately small: take it, move it, say you replied.
 * Anything heavier belongs on the record itself — a row in a queue is a place
 * to act in one click, not a form.
 *
 * Every action is a server action returning `{ ok }` or `{ error }`; none of
 * them throws, so a failure says what went wrong instead of reaching the
 * browser as an opaque digest.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

export function LeadRowActions({
  leadId,
  stage,
  isMine,
  answered,
  stages,
}: {
  leadId: string;
  stage: string;
  isMine: boolean;
  answered: boolean;
  stages: ReadonlyArray<{ value: string; label: string }>;
}) {
  const [result, setResult] = useState<LeadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: (form: FormData) => Promise<LeadActionResult>, entries: Record<string, string>) {
    const form = new FormData();
    for (const [key, value] of Object.entries(entries)) form.append(key, value);
    startTransition(async () => setResult(await action(form)));
  }

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      {!isMine && (
        <button
          type="button"
          style={CONTROL}
          disabled={pending}
          onClick={() => run(claimLeadAction, { id: leadId })}
        >
          Take
        </button>
      )}

      {!answered && (
        <button
          type="button"
          style={CONTROL}
          disabled={pending}
          onClick={() => run(markRespondedAction, { id: leadId })}
          // The clock is the thing an operator is judged on, so the control
          // that stops it says exactly what it does.
          title="Stop the SLA clock — you have replied to this person"
        >
          Replied
        </button>
      )}

      <select
        aria-label="Stage"
        style={{ ...CONTROL, cursor: pending ? "wait" : "pointer" }}
        value={stage}
        disabled={pending}
        onChange={(event) => run(setStageAction, { id: leadId, stage: event.target.value })}
      >
        {stages.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>

      {result && !result.ok && (
        <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}
    </span>
  );
}

/**
 * Work-order mode.
 *
 * `nextHref` is resolved on the server so the button is a plain link: it
 * survives a middle-click, it is keyboard-reachable without JavaScript, and it
 * cannot land on a lead somebody else took while this page was open — the
 * server picks at click time, not at render time.
 *
 * `queueName` names the queue the count and the link belong to. An operator
 * who has opened a saved view is working that view, and a bare "137 waiting"
 * above four rows reads as the whole desk — which is exactly the confusion
 * work-order mode exists to remove.
 */
export function NextItemBar({
  nextHref,
  queueSize,
  queueName = null,
  assignees,
  leadId,
  leadLabel = null,
}: {
  nextHref: string | null;
  queueSize: number;
  /** The saved view or filter being worked. Null on the unfiltered desk. */
  queueName?: string | null;
  assignees: Array<{ id: string; label: string }>;
  leadId: string | null;
  /**
   * Who `leadId` is, already masked by the page. Named in the control because
   * handing over the wrong lead is a silent move of somebody else's work: the
   * bar sits above the whole table, so "this lead" names nothing the operator
   * can see.
   */
  leadLabel?: string | null;
}) {
  const [result, setResult] = useState<LeadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "10px",
        padding: "10px 12px",
        borderBottom: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
      }}
    >
      <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
        {queueSize > 0
          ? queueName
            ? `${queueSize} waiting in ${queueName}`
            : `${queueSize} waiting`
          : queueName
            ? `${queueName} is clear`
            : "Queue clear"}
      </span>

      {nextHref ? (
        <a
          href={nextHref}
          style={{
            height: "30px",
            display: "inline-flex",
            alignItems: "center",
            padding: "0 12px",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-sm)",
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          Next item
        </a>
      ) : (
        <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-3)" }}>
          Nothing waiting on you.
        </span>
      )}

      {leadId && assignees.length > 0 && (
        <select
          aria-label={leadLabel ? `Hand ${leadLabel} to` : "Hand this lead to"}
          defaultValue=""
          disabled={pending}
          style={{ ...CONTROL, height: "30px" }}
          onChange={(event) => {
            const ownerId = event.target.value;
            if (!ownerId) return;
            const form = new FormData();
            form.append("id", leadId);
            form.append("ownerId", ownerId);
            startTransition(async () => setResult(await assignLeadAction(form)));
          }}
        >
          <option value="">{leadLabel ? `Hand ${leadLabel} over to…` : "Hand over to…"}</option>
          {assignees.map((person) => (
            <option key={person.id} value={person.id}>
              {person.label}
            </option>
          ))}
        </select>
      )}

      {result && (
        <span
          role="status"
          style={{
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
          }}
        >
          {result.ok ? result.message : result.error}
        </span>
      )}
    </div>
  );
}

/** Closing with an outcome that is not a pipeline stage. */
export function CloseLeadControl({ leadId }: { leadId: string }) {
  const [result, setResult] = useState<LeadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
      <select
        aria-label="Close as"
        defaultValue=""
        disabled={pending}
        style={CONTROL}
        onChange={(event) => {
          const outcome = event.target.value;
          if (!outcome) return;
          const form = new FormData();
          form.append("id", leadId);
          form.append("outcome", outcome);
          startTransition(async () => setResult(await closeLeadAction(form)));
        }}
      >
        <option value="">Close as…</option>
        <option value="won">Won</option>
        <option value="lost">Lost</option>
        <option value="duplicate">Duplicate</option>
        <option value="spam">Spam</option>
      </select>
      {result && !result.ok && (
        <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}
    </span>
  );
}

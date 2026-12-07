"use client";

import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * The step-up every money control on these two screens shares.
 *
 * Here rather than copied into each file because the rule it enforces is the
 * whole point of the phase: no money action fires from a single click. One
 * implementation means a new control cannot be added without the dialog, and
 * cannot quietly keep the reason box open after a success or drop it on a
 * failure — both of which are bugs in the direction of "just let it through".
 *
 * It imports no server action of its own. Each caller passes the action it
 * means to run, so neither screen pulls the other's mutations into its bundle.
 */

export type MoneyActionResult = { ok: true; message: string } | { ok: false; error: string };

export type Person = { id: string; label: string };

export const CONTROL: React.CSSProperties = {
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

export const FIELD: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-1)",
  fontSize: "var(--ac-text-xs)",
  padding: "0 6px",
  minWidth: "6rem",
};

export const NOTE: React.CSSProperties = {
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-3)",
};

export const PANEL: React.CSSProperties = {
  display: "grid",
  gap: "8px",
  marginTop: "8px",
  padding: "10px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line)",
  background: "var(--ac-surface-2)",
};

/** What the dialog is about to do, once a reason has been typed. */
export type Pending<Result extends MoneyActionResult = MoneyActionResult> = {
  title: string;
  detail: string;
  confirmLabel: string;
  tone?: "danger" | "normal";
  /** The action's own fields. The reason is appended by `confirm`. */
  fields: Record<string, string>;
  action: (form: FormData) => Promise<Result>;
};

/**
 * One dialog per control group, reused for whichever action was asked for.
 *
 * `ReasonDialog` clears the reason whenever `open` changes, so a sentence
 * typed about one package can never be submitted against another — which is
 * why the pending action is held here rather than the dialog being mounted
 * once per button.
 */
export function useReasonedAction<Result extends MoneyActionResult = MoneyActionResult>() {
  const [pending, setPending] = useState<Pending<Result> | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [working, setWorking] = useState(false);

  async function confirm(reason: string) {
    if (!pending) return;
    setWorking(true);
    try {
      const form = new FormData();
      for (const [key, value] of Object.entries(pending.fields)) form.append(key, value);
      form.append("reason", reason);
      const outcome = await pending.action(form);
      setResult(outcome);
      // Closed on success only. A refusal keeps the dialog — and the context
      // that explains it — on screen, because most refusals here are
      // answerable ("somebody else recorded a session, reload").
      if (outcome.ok) setPending(null);
    } finally {
      setWorking(false);
    }
  }

  const dialog = (
    <ReasonDialog
      open={pending !== null}
      title={pending?.title ?? ""}
      detail={pending?.detail}
      confirmLabel={pending?.confirmLabel ?? "Confirm"}
      tone={pending?.tone ?? "danger"}
      busy={working}
      error={result && !result.ok ? result.error : null}
      onCancel={() => {
        setPending(null);
        setResult(null);
      }}
      onConfirm={confirm}
    />
  );

  const message = result ? (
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
  ) : null;

  return {
    ask: (next: Pending<Result>) => {
      setResult(null);
      setPending(next);
    },
    dialog,
    message,
    working,
  };
}

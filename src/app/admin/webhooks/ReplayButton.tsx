"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { replayDeliveryAction, type ReplayResult } from "./actions";

/**
 * The only interactive thing in the inbox.
 *
 * A delivery that may not be replayed does not render a disabled button with
 * no explanation — it renders the sentence saying why, because "greyed out"
 * and "greyed out because the signature failed" are the difference between an
 * operator fixing the shared secret and an operator filing a bug.
 */
export function ReplayButton({
  id,
  refusal,
  label,
}: {
  id: string;
  refusal: string | null;
  label: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ReplayResult | null>(null);

  if (refusal) {
    return (
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", overflowWrap: "anywhere" }}>
        {refusal}
      </span>
    );
  }

  return (
    <span style={{ display: "inline-grid", gap: "6px", minWidth: 0 }}>
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const reason = window.prompt(`Why is ${label} being replayed? (8 characters minimum)`);
          if (!reason) return;
          setResult(null);
          const form = new FormData();
          form.set("id", id);
          form.set("reason", reason);
          startTransition(async () => {
            const outcome = await replayDeliveryAction(form);
            setResult(outcome);
            if (outcome.ok) router.refresh();
          });
        }}
        style={{
          minHeight: "34px",
          padding: "0 12px",
          borderRadius: "var(--ac-radius-sm)",
          border: "1px solid var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          fontSize: "var(--ac-text-xs)",
          fontWeight: 600,
          cursor: pending ? "progress" : "pointer",
        }}
      >
        {pending ? "Replaying…" : "Replay"}
      </button>
      {result && (
        <span
          style={{
            fontSize: "var(--ac-text-xs)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
            overflowWrap: "anywhere",
          }}
        >
          {result.ok ? result.message : result.error}
        </span>
      )}
    </span>
  );
}

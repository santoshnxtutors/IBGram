"use client";

import { useState } from "react";

import { revealFieldAction, type RevealResult } from "../_lib/reveal-actions";
import { ReasonDialog } from "./ReasonDialog";

/**
 * A masked contact detail with a reveal behind a reason.
 *
 * The masked value is what the server rendered; revealing asks the server for
 * the real one and is logged and capped before the value comes back. The
 * revealed value is held in component state only — it is never written back
 * into the page's data, so navigating away re-masks it rather than leaving
 * plain contact details sitting in a client cache.
 */
export function RevealField({
  masked,
  subjectType,
  subjectId,
  field,
  label,
  call = false,
}: {
  masked: string;
  subjectType: string;
  subjectId: string;
  field: "phone" | "email";
  label?: string;
  /** Phone only: once revealed, the number is a `tel:` link, one tap to ring. */
  call?: boolean;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("subjectType", subjectType);
    data.set("subjectId", subjectId);
    data.set("field", field);
    data.set("reason", reason);

    let result: RevealResult;
    try {
      result = await revealFieldAction(data);
    } catch {
      setError("The reveal failed. Nothing was shown and nothing was logged.");
      setBusy(false);
      return;
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRevealed(result.value);
    setRemaining(result.remaining);
    setOpen(false);
  }

  if (revealed !== null) {
    return (
      <span className="inline-flex flex-wrap items-baseline gap-1.5">
        {call && field === "phone" && /\d/.test(revealed) ? (
          <a
            href={`tel:${revealed.replace(/[^\d+]/g, "")}`}
            style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-navy-500)" }}
          >
            Call {revealed}
          </a>
        ) : (
          <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>{revealed}</span>
        )}
        <button
          type="button"
          onClick={() => setRevealed(null)}
          className="underline"
          style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}
        >
          hide
        </button>
        {remaining !== null && (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            ({remaining} reveals left today)
          </span>
        )}
      </span>
    );
  }

  return (
    <>
      <span className="inline-flex flex-wrap items-baseline gap-1.5">
        <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>{masked}</span>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
          className="underline"
          style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
        >
          reveal
        </button>
        {error && (
          <span role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
            {error}
          </span>
        )}
      </span>

      <ReasonDialog
        open={open}
        title={`Reveal ${label ?? field}`}
        detail="Recorded against your name with the reason you give, and counted against your daily reveal cap. Reveal only what you need for the task in front of you."
        confirmLabel="Reveal"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </>
  );
}

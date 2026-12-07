"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { ReasonDialog } from "../../_ui/ReasonDialog";
import { mergeStudentAction } from "./actions";

/** "Merge a duplicate into this student": pick the duplicate, then reason + typed MERGE. */
export function MergeStudentForm({ survivorId, survivorName }: { survivorId: string; survivorName: string }) {
  const router = useRouter();
  const inputId = useId();
  const [duplicate, setDuplicate] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("survivorId", survivorId);
    data.set("duplicate", duplicate);
    data.set("reason", reason);
    try {
      const result = await mergeStudentAction(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setDone(result.message);
      setDuplicate("");
      router.refresh();
    } catch {
      setError("The request did not reach the server. Nothing was changed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxWidth: "36rem" }}>
      <label htmlFor={inputId} style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600 }}>
        Duplicate account (id, email or username)
      </label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
        <input
          id={inputId}
          value={duplicate}
          onChange={(event) => setDuplicate(event.target.value)}
          autoComplete="off"
          style={{
            flex: "1 1 14rem",
            minWidth: 0,
            minHeight: "36px",
            padding: "0 10px",
            border: "1px solid var(--ac-line-strong)",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-surface)",
          }}
        />
        <button
          type="button"
          disabled={duplicate.trim().length < 2}
          onClick={() => {
            setDone(null);
            setOpen(true);
          }}
          style={{
            minHeight: "36px",
            padding: "0 14px",
            borderRadius: "var(--ac-radius-sm)",
            border: "1px solid var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-danger)",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Merge into {survivorName}…
        </button>
      </div>
      {done ? (
        <p role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)", fontWeight: 600 }}>
          {done}
        </p>
      ) : null}
      <ReasonDialog
        open={open}
        title={`Merge "${duplicate.trim()}" into ${survivorName}`}
        detail="Moves the duplicate's classes, packages, payments, invoices, bookings, conversations, threads, homework and family links to this student, then closes the duplicate account. This cannot be undone from the console."
        confirmLabel="Merge and close the duplicate"
        tone="danger"
        requireTyped="MERGE"
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}

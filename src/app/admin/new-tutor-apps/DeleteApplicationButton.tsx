"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { MIN_REASON_LENGTH } from "../_ui/ReasonDialog";

/** Deletes one tutor application, with a confirm step since it is irreversible. */
export function DeleteApplicationButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    // The server refuses a delete without a reason and keeps it on the audit row.
    const reason = window.prompt(
      `Delete the application from ${name}? This also removes their uploaded CV and photo, and cannot be undone.\n\nWhy are you deleting it? (at least ${MIN_REASON_LENGTH} characters, kept on the audit trail)`,
    );
    if (reason === null) return;
    if (reason.trim().length < MIN_REASON_LENGTH) {
      setError(`Not deleted: write a reason of at least ${MIN_REASON_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/admin/api/new-tutor-apps/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "Could not delete this application.");
      }
      router.refresh();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete this application.");
      setBusy(false);
    }
  }

  return (
    <>
      {/* Console geometry: --ac-radius-sm and a 1px hairline, never a pill with
          an off-palette `destructive` wash. --ac-danger is the text-safe red. */}
      <button
        type="button"
        onClick={handleDelete}
        disabled={busy}
        className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold disabled:cursor-not-allowed disabled:opacity-40"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-danger)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        {busy ? "Deleting…" : "Delete"}
      </button>
      {error && (
        <span role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          {error}
        </span>
      )}
    </>
  );
}

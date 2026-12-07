"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Deletes one tutor application, with a confirm step since it is irreversible. */
export function DeleteApplicationButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    if (!window.confirm(`Delete the application from ${name}? This also removes their uploaded CV and photo, and cannot be undone.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/admin/api/new-tutor-apps/${id}`, { method: "DELETE" });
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

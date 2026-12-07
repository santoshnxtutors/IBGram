"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Publishes (status active + approved) or unpublishes a self-signup tutor via
 * the tutor PATCH route.
 *
 * Lives in a Ledger cell, so it is sized to the row: console geometry
 * (--ac-radius-sm, --ac-text-xs) rather than the pill it used to be, and the
 * navy fill states --ac-ink-on-fill explicitly — a solid fill with no text
 * colour inherits --ac-ink and the label vanishes.
 */
export function PublishTutorButton({ tutorId, published }: { tutorId: string; published: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/admin/api/tutors/${tutorId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(published ? { status: "draft", approved: false } : { status: "active", approved: true }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "Could not update this tutor.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update this tutor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className="inline-flex h-7 items-center rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
        style={
          published
            ? { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-warn)" }
            : { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
        }
      >
        {busy ? "Saving…" : published ? "Unpublish" : "Publish"}
      </button>
      {error && (
        <span role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </span>
      )}
    </span>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Approve or reject one submitted tutor profile.
 *
 * The only client code in this cell, and it carries no data of its own: the row
 * is server-rendered, so nothing but the tutor's id and its two review flags
 * reach the browser. Shaped after /admin/tutor-signups' PublishTutorButton —
 * console geometry (--ac-radius-sm, --ac-text-xs), the navy fill states
 * --ac-ink-on-fill explicitly, and a failure renders in the cell rather than as
 * a toast that scrolls away from the row it belongs to.
 */
export function ReviewButtons({
  tutorId,
  name,
  approved,
  status,
}: {
  tutorId: string;
  name: string;
  approved: boolean;
  status: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function review(action: "approve" | "reject") {
    if (action === "reject" && !window.confirm(`Reject ${name}'s profile? It stops being public immediately.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/admin/api/tutor-applications/${tutorId}/`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        // `tutors.verify`, not the `tutors.edit` that got you onto this page, so
        // a refusal is a normal outcome and has to say so rather than look like
        // a click that did nothing.
        throw new Error(body?.error ?? `That change was refused (${response.status}).`);
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update this profile.");
    } finally {
      setBusy(false);
    }
  }

  // Exactly the old conditions: nothing to approve on a row that is already
  // live, nothing to reject on one already archived.
  const live = approved && status === "active";

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {!live && (
        <button
          type="button"
          disabled={busy}
          onClick={() => review("approve")}
          className="inline-flex h-7 items-center rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
          style={{
            borderColor: "var(--ac-navy-500)",
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
          }}
        >
          {busy ? "Saving…" : "Approve"}
        </button>
      )}
      {status !== "archived" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => review("reject")}
          className="inline-flex h-7 items-center rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-danger)",
          }}
        >
          Reject
        </button>
      )}
      {error && (
        <span role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </span>
      )}
    </span>
  );
}

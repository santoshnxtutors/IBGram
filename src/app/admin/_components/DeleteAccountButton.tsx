"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * Permanently deletes a student or tutor account, behind a typed reason and an
 * explicit confirmation.
 *
 * `DELETE /admin/api/accounts/[id]` now holds `access.manage`, which is
 * reason-gated: without a written reason the server answers 422, so the old
 * `window.prompt("type DELETE")` flow could no longer complete at all. The
 * reason is also the thing that makes the audit row useful — this is a hard
 * delete with no backup, so "who removed this account and why" has to be
 * answerable afterwards.
 */
export function DeleteAccountButton({
  userId,
  name,
  isTutor,
}: {
  userId: string;
  name: string;
  isTutor: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const what = isTutor
    ? "account, tutor profile and public tutor page"
    : "account and student profile";

  async function handleConfirm(reason: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/admin/api/accounts/${userId}/`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "Could not delete this account.");
      }
      setOpen(false);
      setBusy(false);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete this account.");
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        disabled={busy}
        className="rounded-full border border-[var(--ac-danger)] px-4 py-2 text-xs font-bold text-[var(--ac-danger)] transition-colors hover:bg-[var(--ac-danger-50)] disabled:opacity-50"
      >
        {busy ? "Deleting…" : "Delete account"}
      </button>

      <ReasonDialog
        open={open}
        title={`Permanently delete ${name}`}
        detail={`This removes their ${what}, plus every demo request and booking they have. There is no backup and this cannot be undone.`}
        confirmLabel="Delete account"
        requireTyped="DELETE"
        tone="danger"
        error={error}
        busy={busy}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={handleConfirm}
      />
    </>
  );
}

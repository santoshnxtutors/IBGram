"use client";

import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * "View as" on a student's or tutor's record: a typed reason, then their
 * dashboard opens in this tab under a 30-minute view-as ticket.
 *
 * "Act as" is the same with changes allowed. It is only rendered for someone
 * holding the second grant, `impersonate.write`, and asks for a typed word on
 * top of the reason because what follows is saved to somebody else's account.
 */
export function ViewAsButton({
  targetUserId,
  targetLabel,
  returnTo,
  mayWrite,
}: {
  targetUserId: string;
  targetLabel: string;
  returnTo: string;
  mayWrite: boolean;
}) {
  const [mode, setMode] = useState<"view" | "act" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(reason: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/admin/api/impersonation/start/", {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetUserId, reason, canWrite: mode === "act", returnTo }),
      });
      const body = (await res.json().catch(() => null)) as { href?: string; error?: string } | null;
      if (!res.ok || !body?.href) {
        setError(body?.error ?? `View-as could not start (${res.status}). Nothing was opened.`);
        return;
      }
      // A full load: the dashboard is a different layout tree, read under the new cookie.
      window.location.assign(body.href);
    } catch {
      setError("The server could not be reached. Nothing was opened.");
    } finally {
      setBusy(false);
    }
  }

  function open(next: "view" | "act") {
    setError(null);
    setMode(next);
  }

  return (
    <>
      <button type="button" onClick={() => open("view")} className={buttonClass} style={buttonStyle}>
        View as {targetLabel.split(" ")[0] || targetLabel}
      </button>
      {mayWrite && (
        <button type="button" onClick={() => open("act")} className={buttonClass} style={dangerStyle}>
          Act as…
        </button>
      )}
      <ReasonDialog
        open={mode !== null}
        title={mode === "act" ? `Act as ${targetLabel}` : `View the dashboard as ${targetLabel}`}
        detail={
          mode === "act"
            ? "Opens their dashboard in this tab for up to 30 minutes WITH changes allowed: anything you save is saved to their account. Every page is logged against your name with this reason."
            : "Opens their dashboard in this tab for up to 30 minutes, read-only: anything that would save is refused. Every page is logged against your name with this reason."
        }
        confirmLabel={mode === "act" ? "Open, changes allowed" : "Open their dashboard"}
        requireTyped={mode === "act" ? "ACT AS" : undefined}
        tone={mode === "act" ? "danger" : "normal"}
        error={error}
        busy={busy}
        onCancel={() => {
          setMode(null);
          setError(null);
        }}
        onConfirm={start}
      />
    </>
  );
}

const buttonClass = "rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold";
const buttonStyle = {
  borderColor: "var(--ac-line-strong)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
} as const;
const dangerStyle = { ...buttonStyle, borderColor: "var(--ac-danger)", color: "var(--ac-danger)" } as const;

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ReasonDialog } from "./ReasonDialog";

export type ReasonActionResult = { ok: true; message: string } | { ok: false; error: string };

const BUTTON: React.CSSProperties = {
  minHeight: "32px",
  padding: "0 12px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

/**
 * One button, one reasoned server action. The action receives `fields` plus
 * `reason` as FormData and never throws (it returns `{ ok, error }`), the same
 * contract every admin action here follows.
 */
export function ReasonActionButton({
  label,
  title,
  detail,
  confirmLabel,
  fields,
  action,
  tone = "normal",
  requireTyped,
}: {
  label: string;
  title: string;
  detail: string;
  confirmLabel: string;
  fields: Record<string, string>;
  action: (form: FormData) => Promise<ReasonActionResult>;
  tone?: "danger" | "normal";
  requireTyped?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    data.set("reason", reason);
    let result: ReasonActionResult;
    try {
      result = await action(data);
    } catch {
      setBusy(false);
      setError("The request did not reach the server. Nothing was changed. Try again.");
      return;
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOpen(false);
    setDone(result.message);
    router.refresh();
  }

  if (done) {
    return (
      <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)", fontWeight: 600 }}>
        {done}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        style={{ ...BUTTON, color: tone === "danger" ? "var(--ac-danger)" : "var(--ac-navy-500)" }}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <ReasonDialog
        open={open}
        title={title}
        detail={detail}
        confirmLabel={confirmLabel}
        tone={tone}
        requireTyped={requireTyped}
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </>
  );
}

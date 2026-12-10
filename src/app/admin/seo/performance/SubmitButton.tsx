"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/**
 * A button that looks like the console's buttons, for a form submit.
 *
 * Disabled and relabelled while its form's action runs. "Re-submit all" makes
 * eleven Google calls, and a button that does nothing visible for those
 * seconds gets clicked again — each extra click queues another full run.
 */
export function SubmitButton({
  children,
  tone,
  pendingLabel = "Working…",
}: {
  children: ReactNode;
  tone?: "primary" | "quiet";
  pendingLabel?: string;
}) {
  const { pending } = useFormStatus();
  const primary = tone !== "quiet";
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending || undefined}
      className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold disabled:cursor-wait disabled:opacity-70"
      style={{
        borderColor: primary ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: primary ? "var(--ac-navy-500)" : "var(--ac-surface)",
        color: primary ? "var(--ac-ink-on-fill)" : "var(--ac-navy-500)",
      }}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

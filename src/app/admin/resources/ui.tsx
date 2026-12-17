import type { ReactNode } from "react";

import { STATUS_LABEL, type QuestionStatus } from "@/lib/resources/review";

/** The few pieces every Resources admin client shares. */

export const input =
  "h-9 rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-2.5 text-sm text-[var(--ac-ink)] outline-none focus-visible:border-[var(--ac-navy-500)] focus-visible:ring-2 focus-visible:ring-[var(--ac-navy-500)]/25";
export const button =
  "inline-flex h-9 items-center justify-center rounded-[var(--ac-radius-sm)] px-3.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
export const primary = { background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" } as const;
export const secondary = { border: "1px solid var(--ac-line-strong)", color: "var(--ac-ink)", background: "var(--ac-surface)" } as const;

export function Message({ tone, children }: { tone: "ok" | "error"; children: ReactNode }) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className="mt-2 whitespace-pre-wrap rounded-[var(--ac-radius-sm)] px-3 py-2 text-sm font-medium"
      style={tone === "ok" ? { background: "var(--ac-ok-50)", color: "var(--ac-ok)" } : { background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
    >
      {children}
    </p>
  );
}

const TONE: Record<QuestionStatus, { background: string; color: string }> = {
  draft: { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" },
  checked: { background: "var(--ac-warn-50)", color: "var(--ac-warn)" },
  approved: { background: "var(--ac-info-50)", color: "var(--ac-info)" },
  published: { background: "var(--ac-ok-50)", color: "var(--ac-ok)" },
};

export function StatusPill({ status }: { status: QuestionStatus }) {
  return (
    <span className="inline-flex h-6 items-center rounded-full px-2.5 text-xs font-bold" style={TONE[status]}>
      {STATUS_LABEL[status]}
    </span>
  );
}

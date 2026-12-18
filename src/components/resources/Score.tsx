import type { ReactNode } from "react";

import { DP_OBJECTIVES, MYP_CRITERIA, type Tally } from "@/lib/resources/types";

/** MYP criteria A–D and DP assessment objectives AO1–AO6 never share a key, so one lookup names both. */
const NAMED: Record<string, string> = { ...MYP_CRITERIA, ...DP_OBJECTIVES };

/**
 * The result of a sitting: the score, large, and where the marks went. The
 * weakest area is named, because "61/80" says how it went and "start with
 * Calculus" says what to do next. Presentational: no state of its own.
 */

export function ScoreHead({
  score,
  max,
  minutes,
  saving = "idle",
  children,
}: {
  score: number;
  max: number;
  minutes: number | null;
  saving?: "idle" | "saving" | "saved" | "failed";
  children?: ReactNode;
}) {
  const pct = max > 0 ? Math.round((score / max) * 100) : 0;
  return (
    <section className="st-card rs-rise flex flex-wrap items-end gap-x-8 gap-y-4 px-5 py-5 sm:px-6" aria-label="Your score">
      <div>
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--ac-ink-3)" }}>
          Your score
        </p>
        <p className="mt-1 flex items-baseline gap-3">
          <span className="text-5xl font-extrabold tabular-nums tracking-[-0.03em]" style={{ color: "var(--ac-ink)" }}>
            {score}
            <span className="text-2xl font-bold" style={{ color: "var(--ac-ink-3)" }}>
              /{max}
            </span>
          </span>
          <span className="font-mono text-lg font-bold tabular-nums" style={{ color: "var(--ac-navy-500)" }}>
            {pct}%
          </span>
        </p>
        <p className="mt-1 text-sm" style={{ color: "var(--ac-ink-2)" }} aria-live="polite">
          {minutes !== null ? `${minutes} min · ` : ""}
          {saving === "saving"
            ? "Updating your score…"
            : saving === "saved"
              ? "Score updated with your ticks."
              : saving === "failed"
                ? "Your ticks did not save. Tick again to retry."
                : "Tick the method marks you earned below and the score updates."}
        </p>
      </div>
      {children && <div className="rs-noprint ml-auto flex flex-wrap items-center gap-3">{children}</div>}
    </section>
  );
}

export function Breakdown({ tally, title = "Where the marks went" }: { tally: Tally; title?: string }) {
  const rows = Object.entries(tally)
    .filter(([, v]) => v.max > 0)
    .map(([key, v]) => ({ key, name: NAMED[key] ? `${key} · ${NAMED[key]}` : key, ...v, share: v.got / v.max }));
  if (rows.length < 2) return null;
  const criteria = rows.every((r) => NAMED[r.key]);
  if (criteria) rows.sort((a, b) => a.key.localeCompare(b.key));
  else rows.sort((a, b) => b.max - a.max);
  const weakest = rows.filter((r) => r.max >= 3).sort((a, b) => a.share - b.share)[0];

  return (
    <section className="st-card px-5 py-5 sm:px-6" aria-label={title}>
      <h2 className="st-h2">{title}</h2>
      <ul className="mt-4 grid gap-x-8 gap-y-3.5 @2xl:grid-cols-2">
        {rows.map((r) => (
          <li key={r.key} className="min-w-0">
            <div className="flex items-baseline gap-3 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                {r.name}
              </span>
              <span className="font-mono font-bold tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
                {r.got}/{r.max}
              </span>
            </div>
            <span className="mt-1.5 block h-2 overflow-hidden rounded-full" style={{ background: "var(--st-progress-track, #e4eef9)" }}>
              <span
                className="rs-fill block h-full rounded-full"
                style={{
                  width: `${Math.round(r.share * 100)}%`,
                  background: r.share >= 0.8 ? "var(--st-done, #17a64a)" : r.share >= 0.5 ? "var(--st-progress, #17699e)" : "var(--ac-danger)",
                }}
              />
            </span>
          </li>
        ))}
      </ul>
      {weakest && weakest.share < 0.8 && (
        <p className="mt-4 rounded-[var(--ac-radius-sm)] px-4 py-3 text-sm" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
          <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
            Start with {weakest.name}.
          </span>{" "}
          It cost you the most: {weakest.max - weakest.got} of {weakest.max} marks. Read those worked solutions first, then sit
          the questions again.
        </p>
      )}
    </section>
  );
}

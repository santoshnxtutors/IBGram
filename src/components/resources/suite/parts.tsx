import type { ReactNode } from "react";

import { isTrialFull, trialChoicesHref } from "@/lib/resources/trial";

import "../glass.css";

/** Shared look for the suite hub: criterion colours, chips, progress, panels. */

/** MYP criteria A–D, and DP assessment objectives AO1–AO6. */
export const CRITERION_COLOUR: Record<string, string> = {
  A: "#1c47a8",
  B: "#7a3fb8",
  C: "#0f7a6e",
  D: "#b5520a",
  AO1: "#1c47a8",
  AO2: "#7a3fb8",
  AO3: "#0f7a6e",
  AO4: "#b5520a",
  AO5: "#9b1c4f",
  AO6: "#4d5b12",
};
export const CRITERION_TINT: Record<string, string> = {
  A: "#edf2fb",
  B: "#f4edfb",
  C: "#e8f5f3",
  D: "#fbf0e6",
  AO1: "#edf2fb",
  AO2: "#f4edfb",
  AO3: "#e8f5f3",
  AO4: "#fbf0e6",
  AO5: "#fbeaf1",
  AO6: "#f1f4e3",
};
export const ANGLE_NAME: Record<string, string> = {
  know: "Know it",
  do: "Do it",
  reverse: "Reverse it",
  error: "Spot the error",
  explain: "Explain it",
  use: "Use it",
};

export function CriterionChip({ k, children }: { k: string; children?: ReactNode }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold"
      style={{ background: CRITERION_TINT[k] ?? "#eef2f7", color: CRITERION_COLOUR[k] ?? "#41506b" }}
    >
      {k}
      {children}
    </span>
  );
}

export function Bar({ value, colour = "#1c47a8", label }: { value: number; colour?: string; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 w-full overflow-hidden rounded-full bg-[#e6edf6]">
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: colour }} />
    </div>
  );
}

export function Panel({ children, className = "", as: Tag = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" }) {
  return <Tag className={`rounded-2xl border border-[#e3eaf3] bg-white shadow-[0_1px_2px_rgba(11,21,48,.04)] ${className}`}>{children}</Tag>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5d6b85]">{children}</p>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Panel className="px-6 py-10 text-center">
      <p className="font-bold text-[#0b1530]">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-[#41506b]">{children}</p>}
    </Panel>
  );
}

/** The number or letter that leads a line. In a row with `items-baseline` it stands level with the first line, however tall that line is. */
export function Num({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span aria-hidden className={`rs-num inline-grid size-6 shrink-0 place-items-center rounded-full bg-[#2f7bff]/12 text-[13px] leading-none font-bold text-[#14397f] ${className}`}>
      {children}
    </span>
  );
}

export const button = {
  primary:
    "inline-flex items-center justify-center gap-2 rounded-xl bg-[#f6871f] px-5 py-2.5 font-bold text-[#0b1530] transition-colors hover:bg-[#ff9638] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f2350] disabled:opacity-60",
  glass:
    "rs-glass-go inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] disabled:opacity-60",
  quiet:
    "inline-flex items-center justify-center gap-2 rounded-xl border border-[#cbd5e3] bg-white px-4 py-2 font-semibold text-[#0b1530] transition-colors hover:bg-[#f4f8fe] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] disabled:opacity-60",
};

/**
 * An action's error, as an alert. A trial's "share used up" message links to the course page,
 * where the ways to unlock the whole course are listed. `tone="note"`: told, not an error.
 */
export function ErrorNote({ error, slug, className = "", tone = "error" }: { error: string; slug: string; className?: string; tone?: "error" | "note" }) {
  const look = tone === "note" ? "bg-[#fff4e5] text-[#8a4b00]" : "bg-[#fdecea] text-[#b42318]";
  return (
    <p role={tone === "note" ? "status" : "alert"} className={`rounded-xl px-4 py-3 font-semibold ${look} ${className}`.trim()}>
      {error}
      {isTrialFull(error) && (
        <>
          {" "}
          <a href={trialChoicesHref(slug)} className="underline underline-offset-2">
            See your choices
          </a>
        </>
      )}
    </p>
  );
}

/**
 * The Shelf — the student dashboard's signature (docs/designstudent.md §6.3).
 *
 * Each subject the student takes is a book spine standing on a shelf. The
 * spine fills to **topics covered ÷ topics in the syllabus map**, and the
 * working band (1–7) sits on top. It encodes exactly what the attainment rows
 * did, but reads in one glance, and it is IBGram's own object — the book from
 * the logo — rather than a dashboard tile.
 *
 * Underneath it is an honest bar chart: one series, one hue, bars anchored to
 * a baseline, values in text ink beside them, never colour alone. A screen
 * reader gets a real table instead of the picture.
 *
 * Under 640px (a phone) the spines lie down as horizontal bars, one row per
 * subject, so long IB subject names still fit.
 */
import Link from "next/link";

import { cn } from "@/lib/utils";

export type ShelfSubject = {
  subject: string;
  /** 1–7, or null when the subject has not been graded yet. */
  band: number | null;
  topicsCovered?: number;
  topicsTotal?: number;
};

/** IB subject names are long; a spine has room for about ten characters a line. */
const SHORT: Array<[RegExp, string]> = [
  [/analysis (and|&) approaches/i, "AA"],
  [/applications (and|&) interpretation/i, "AI"],
  [/language (and|&) literature/i, "Lang & Lit"],
  [/environmental systems (and|&) societies/i, "ESS"],
  [/theory of knowledge/i, "TOK"],
  [/extended essay/i, "EE"],
  [/computer science/i, "Comp Sci"],
  [/business management/i, "Business"],
  [/higher level/i, "HL"],
  [/standard level/i, "SL"],
  [/mathematics/i, "Maths"],
];

/** "Mathematics: Analysis and Approaches HL" → "Maths AA HL". */
export function shortSubject(subject: string): string {
  let short = subject;
  for (const [pattern, replacement] of SHORT)
    short = short.replace(pattern, replacement);
  return short
    .replace(/[:\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type Kind = "covered" | "unmapped" | "ungraded";

function describe(row: ShelfSubject): {
  kind: Kind;
  pct: number;
  band: number | null;
  caption: string;
} {
  if (row.band == null || !Number.isFinite(row.band)) {
    return { kind: "ungraded", pct: 0, band: null, caption: "Not graded yet" };
  }
  const band = Math.max(1, Math.min(7, Math.round(row.band)));
  const total = row.topicsTotal ?? 0;
  const covered = row.topicsCovered ?? 0;
  if (!Number.isFinite(total) || total <= 0) {
    // Never "0 of 0": that reads as a student who has covered nothing.
    return { kind: "unmapped", pct: 0, band, caption: "Topics not mapped yet" };
  }
  const pct = Math.max(0, Math.min(100, (covered / total) * 100));
  return { kind: "covered", pct, band, caption: `${covered}/${total} topics` };
}

function sentence(row: ShelfSubject, unavailable: boolean): string {
  const d = describe(row);
  if (d.kind === "ungraded")
    return `${row.subject}: ${unavailable ? "not available yet" : "not graded yet"}`;
  if (d.kind === "unmapped")
    return `${row.subject}: band ${d.band} of 7, topics not mapped yet`;
  return `${row.subject}: band ${d.band} of 7, ${row.topicsCovered} of ${row.topicsTotal} topics covered`;
}

/** A diagonal hatch for "graded, but no syllabus map to measure against". */
const HATCH =
  "repeating-linear-gradient(135deg, var(--st-progress-track) 0 6px, var(--ac-surface-2) 6px 12px)";

export function Shelf({
  subjects,
  href,
  unavailable = false,
  linkLabel = "See every subject",
  className,
}: {
  subjects: ShelfSubject[];
  /** Where a spine leads — the per-subject detail on Classes. */
  href: string;
  /** The attainment tables are not switched on here: say so, don't say "not graded". */
  unavailable?: boolean;
  /** The keyboard link under the shelf. `null` where the detail sits directly below it. */
  linkLabel?: string | null;
  className?: string;
}) {
  const rows = subjects.slice(0, 8);

  return (
    <div className={cn("relative min-w-0", className)}>
      {/**
       * What a screen reader reads instead of the picture.
       *
       * Wrapped, not `sr-only` itself: a table ignores the 1px width `sr-only`
       * sets and grows to its content (564px for six IB subjects), and an
       * absolutely positioned box escapes `main`'s overflow clip — the whole
       * page then scrolls sideways on a phone. The div clips it.
       */}
      <div className="sr-only">
        <table>
          <caption>Your subjects: band and topics covered</caption>
          <thead>
            <tr>
              <th scope="col">Subject</th>
              <th scope="col">Band</th>
              <th scope="col">Topics covered</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const d = describe(row);
              return (
                <tr key={row.subject}>
                  <th scope="row">{row.subject}</th>
                  <td>
                    {d.band
                      ? `${d.band} of 7`
                      : unavailable
                        ? "Not available yet"
                        : "Not graded yet"}
                  </td>
                  <td>
                    {d.kind === "covered"
                      ? `${row.topicsCovered} of ${row.topicsTotal}`
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/**
       * From 640px: spines standing on a shelf. Each column is ONE link (band,
       * spine and name), so the whole column is the target, and hovering or
       * focusing it shows the tooltip. Columns share the width, 44 to 80px
       * each, so six IB subjects fit a side panel without scrolling sideways.
       */}
      <ul className="hidden auto-cols-[minmax(2.75rem,5rem)] grid-flow-col justify-start pt-2 sm:grid">
        {rows.map((row, index) => {
          const d = describe(row);
          const label = sentence(row, unavailable);
          // The tooltip opens inwards at either end of the shelf.
          const anchor =
            index === 0 ? "left-0" : index === rows.length - 1 ? "right-0" : "left-1/2 -translate-x-1/2";
          return (
            <li key={row.subject} className="min-w-0">
              <Link
                href={href}
                aria-label={label}
                className="group relative flex h-full flex-col items-center rounded-[10px] px-1 pb-1"
              >
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute bottom-[calc(100%+4px)] z-10 hidden w-max max-w-[13rem] rounded-[10px] px-3 py-2 text-left text-[length:var(--ac-text-xs)] font-semibold leading-snug group-hover:block group-focus-visible:block",
                    anchor,
                  )}
                  style={{ background: "var(--st-hero)", color: "var(--st-hero-ink)", boxShadow: "var(--st-shadow-2)" }}
                >
                  {label}
                </span>

                <span
                  aria-hidden
                  className="st-display mb-1.5 text-[1.25rem] font-bold leading-none"
                  style={{ color: d.band ? "var(--ac-navy-900)" : "var(--ac-ink-3)" }}
                >
                  {d.band ?? "—"}
                </span>

                {/* The spine: 56px at most, 120px tall, a rounded top and a flat foot. */}
                <span
                  aria-hidden
                  className="relative block h-[7.5rem] w-full max-w-14 overflow-hidden rounded-t-[8px] transition-transform duration-200 group-hover:-translate-y-0.5"
                  style={
                    d.kind === "ungraded"
                      ? { border: "2px dashed var(--ac-line-strong)", borderBottom: "none", background: "var(--ac-surface)" }
                      : { background: d.kind === "unmapped" ? HATCH : "var(--st-progress-track)" }
                  }
                >
                  {d.kind === "covered" && (
                    <span
                      className="st-grow absolute inset-x-0 bottom-0 block rounded-t-[6px]"
                      style={{
                        height: `${Math.max(d.pct, 4)}%`,
                        background: "var(--st-progress)",
                        animationDelay: `${index * 40}ms`,
                      }}
                    />
                  )}
                  {/* Two hairlines near the top: the bands on a book's spine. */}
                  <span className="absolute inset-x-2 top-3 block h-px" style={{ background: "rgba(255,255,255,0.55)" }} />
                  <span
                    className="absolute inset-x-2 top-[18px] block h-px"
                    style={{ background: "rgba(255,255,255,0.55)" }}
                  />
                </span>

                {/* This column's stretch of the shelf: one 2px ink line under every spine. */}
                <span aria-hidden className="-mx-1 block h-0.5 self-stretch" style={{ background: "var(--ac-navy-900)" }} />

                <span
                  aria-hidden
                  className="mt-2 line-clamp-2 w-full text-center text-[length:var(--ac-text-sm)] font-semibold leading-tight [overflow-wrap:anywhere]"
                  style={{ color: "var(--ac-ink)" }}
                >
                  {shortSubject(row.subject)}
                </span>
                <span
                  aria-hidden
                  className="ac-num mt-1 block text-center text-[length:var(--ac-text-xs)] leading-tight"
                  style={{ color: "var(--ac-ink-3)" }}
                >
                  {d.kind === "covered"
                    ? `${row.topicsCovered}/${row.topicsTotal}`
                    : d.kind === "unmapped"
                      ? "not mapped yet"
                      : unavailable
                        ? "not yet"
                        : "not graded"}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      {/* ---- Under 640px: the spines lie down, one row per subject. ---- */}
      <ul className="flex flex-col gap-2 sm:hidden">
        {rows.map((row) => {
          const d = describe(row);
          return (
            <li key={row.subject}>
              <Link href={href} aria-label={sentence(row, unavailable)} className="block rounded-[10px] py-1.5">
                <span aria-hidden className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {row.subject}
                  </span>
                  <span
                    className="ac-num shrink-0 text-[length:var(--ac-text-sm)] font-bold"
                    style={{ color: d.band ? "var(--ac-navy-900)" : "var(--ac-ink-3)" }}
                  >
                    {d.band
                      ? `Band ${d.band}${d.kind === "covered" ? ` · ${row.topicsCovered}/${row.topicsTotal}` : ""}`
                      : unavailable
                        ? "Not available yet"
                        : "Not graded yet"}
                  </span>
                </span>
                <span
                  aria-hidden
                  className="mt-2 block h-2.5 w-full overflow-hidden rounded-full"
                  style={
                    d.kind === "ungraded"
                      ? { border: "1.5px dashed var(--ac-line-strong)" }
                      : { background: d.kind === "unmapped" ? HATCH : "var(--st-progress-track)" }
                  }
                >
                  {d.kind === "covered" && (
                    <span
                      className="block h-full rounded-full"
                      style={{ width: `${Math.max(d.pct, 3)}%`, background: "var(--st-progress)" }}
                    />
                  )}
                </span>
                {d.kind === "unmapped" && (
                  <span
                    aria-hidden
                    className="mt-1 block text-[length:var(--ac-text-xs)]"
                    style={{ color: "var(--ac-ink-3)" }}
                  >
                    Topics not mapped yet
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>

      {/* The caveat, always on screen, and a plain link to the detail. */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p
          className="max-w-[46ch] text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-ink-3)" }}
        >
          Band is worked out from your tutors&apos; lesson ratings and topics
          covered. It is not a predicted grade.
        </p>
        {linkLabel && (
          <Link
            href={href}
            className="inline-flex min-h-11 shrink-0 items-center font-semibold underline decoration-[1.5px] underline-offset-4"
            style={{ color: "var(--ac-navy-500)" }}
          >
            {linkLabel}
          </Link>
        )}
      </div>
    </div>
  );
}

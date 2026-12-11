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
 * Under 384px of width (a phone) the spines lie down as horizontal bars, one
 * row per subject, so long IB subject names still fit.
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
    <div className={cn("@container relative min-w-0", className)}>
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

      {/* ---- Wide: spines standing on a shelf. ---- */}
      <div aria-hidden className="hidden @sm:block">
        <div className="st-scroll-x -mx-1 px-1 pt-9">
          <ul
            className="flex min-w-max items-end gap-2 border-b-2 pb-0 @lg:gap-3"
            style={{ borderColor: "var(--ac-navy-900)" }}
          >
            {rows.map((row, index) => {
              const d = describe(row);
              return (
                <li key={row.subject} className="w-[4.25rem] shrink-0 @lg:w-[4.5rem]">
                  <Link
                    href={href}
                    tabIndex={-1}
                    className="group relative flex flex-col items-center"
                  >
                    {/* The tooltip: the full name and both facts. */}
                    <span
                      className="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 z-10 hidden w-max max-w-[14rem] -translate-x-1/2 rounded-[10px] px-3 py-2 text-left text-[length:var(--ac-text-xs)] font-semibold leading-snug group-hover:block"
                      style={{
                        background: "var(--st-hero)",
                        color: "var(--st-hero-ink)",
                        boxShadow: "var(--st-shadow-2)",
                      }}
                    >
                      {sentence(row, unavailable)}
                    </span>

                    <span
                      className="st-display mb-1.5 text-[1.375rem] font-bold leading-none"
                      style={{
                        color: d.band
                          ? "var(--ac-navy-900)"
                          : "var(--ac-ink-3)",
                      }}
                    >
                      {d.band ?? "—"}
                    </span>

                    {/* The spine. Rounded top, square foot on the shelf. */}
                    <span
                      className="relative block h-[7.5rem] w-12 overflow-hidden rounded-t-[12px] rounded-b-[3px] transition-transform duration-200 group-hover:-translate-y-0.5"
                      style={
                        d.kind === "ungraded"
                          ? {
                              border: "2px dashed var(--ac-line-strong)",
                              background: "var(--ac-surface)",
                            }
                          : {
                              background:
                                d.kind === "unmapped"
                                  ? HATCH
                                  : "var(--st-progress-track)",
                            }
                      }
                    >
                      {d.kind === "covered" && (
                        <span
                          className="st-grow absolute inset-x-0 bottom-0 block rounded-t-[8px]"
                          style={{
                            height: `${Math.max(d.pct, 4)}%`,
                            background: "var(--st-progress)",
                            animationDelay: `${index * 60}ms`,
                          }}
                        />
                      )}
                      {/* Two hairlines near the top: the bands on a book's spine. */}
                      <span
                        className="absolute inset-x-2 top-3 block h-px"
                        style={{ background: "rgba(255,255,255,0.55)" }}
                      />
                      <span
                        className="absolute inset-x-2 top-[18px] block h-px"
                        style={{ background: "rgba(255,255,255,0.55)" }}
                      />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <ul className="mt-2.5 flex min-w-max gap-2 @lg:gap-3">
            {rows.map((row) => {
              const d = describe(row);
              return (
                <li
                  key={row.subject}
                  className="w-[4.25rem] shrink-0 text-center @lg:w-[4.5rem]"
                >
                  <span
                    className="line-clamp-2 text-[length:var(--ac-text-xs)] font-bold leading-tight"
                    style={{ color: "var(--ac-ink)" }}
                  >
                    {shortSubject(row.subject)}
                  </span>
                  <span
                    className="ac-num mt-1 block text-[11px] leading-tight"
                    style={{ color: "var(--ac-ink-3)" }}
                  >
                    {d.kind === "ungraded" && unavailable
                      ? "Not yet"
                      : d.kind === "covered"
                        ? d.caption
                        : d.kind === "unmapped"
                          ? "Not mapped"
                          : "Not graded"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {/* ---- Narrow: the spines lie down. ---- */}
      <ul aria-hidden className="flex flex-col gap-4 @sm:hidden">
        {rows.map((row) => {
          const d = describe(row);
          return (
            <li key={row.subject}>
              <Link href={href} tabIndex={-1} className="block">
                <span className="flex items-baseline justify-between gap-3">
                  <span
                    className="min-w-0 truncate font-semibold"
                    style={{ color: "var(--ac-ink)" }}
                  >
                    {row.subject}
                  </span>
                  <span
                    className="shrink-0 text-[length:var(--ac-text-sm)] font-bold"
                    style={{
                      color: d.band ? "var(--ac-navy-900)" : "var(--ac-ink-3)",
                    }}
                  >
                    {d.band
                      ? `Band ${d.band}`
                      : unavailable
                        ? "Not available yet"
                        : "Not graded yet"}
                  </span>
                </span>
                <span
                  className="mt-2 block h-2.5 w-full overflow-hidden rounded-full"
                  style={
                    d.kind === "ungraded"
                      ? { border: "1.5px dashed var(--ac-line-strong)" }
                      : {
                          background:
                            d.kind === "unmapped"
                              ? HATCH
                              : "var(--st-progress-track)",
                        }
                  }
                >
                  {d.kind === "covered" && (
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: `${Math.max(d.pct, 3)}%`,
                        background: "var(--st-progress)",
                      }}
                    />
                  )}
                </span>
                {d.kind !== "ungraded" && (
                  <span
                    className="ac-num mt-1 block text-[length:var(--ac-text-xs)]"
                    style={{ color: "var(--ac-ink-3)" }}
                  >
                    {d.caption}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>

      {/* One real link for keyboards: the pictures above are pointer shortcuts. */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p
          className="max-w-[46ch] text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-ink-3)" }}
        >
          Band is worked out from your tutors&apos; lesson ratings and the
          topics covered. It is not a predicted grade.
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

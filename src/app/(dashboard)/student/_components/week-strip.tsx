import { StatusDot, type DotTone } from "@/components/student";
import type { ClassTone, WeekDay } from "@/lib/student/week";

/**
 * The §4.4 "this week" strip: seven days starting today, each class a dot
 * coloured by status (studentplan.md Phase S1).
 *
 * Presentational and pure — `weekStrip()` has already done the timezone work
 * and the bucketing, so this file contains no date arithmetic at all and
 * cannot disagree with the rest of the page about what day it is.
 *
 * ## Colour never carries the meaning
 *
 * §4.1: "colour never carries meaning alone — always a glyph or a word with
 * it." A seven-column strip on a 360px screen has no room for a word beside
 * each dot, so the word arrives three other ways and the dot is never the only
 * carrier:
 *
 *   - a `title` on every dot — "Mathematics · 16:30 · Scheduled";
 *   - one `sr-only` sentence per day, which is what a screen reader reads
 *     (the visual column is `aria-hidden`, so nothing is announced twice);
 *   - a legend underneath, built from `StatusDot`, which ships the dot WITH
 *     its word. Only the tones actually in this week appear, so it explains
 *     what is on screen rather than listing five states for a quiet week.
 *
 * ## Why it cannot scroll sideways
 *
 * `grid-cols-7` with `min-w-0` on every column and nothing wider than a dot
 * inside. 360px / 7 is 51px, and the only text in a column is one letter and
 * at most two digits.
 */

/** Azure in progress, orange needs you, green settled, danger cancelled (§4.5). */
const TONES: Record<ClassTone, { fill: string; dot: DotTone; label: string }> = {
  progress: { fill: "var(--st-progress)", dot: "info", label: "Scheduled" },
  attention: { fill: "var(--ac-orange-500)", dot: "warn", label: "Needs you" },
  settled: { fill: "var(--ac-green-600)", dot: "ok", label: "Done" },
  danger: { fill: "var(--ac-danger)", dot: "danger", label: "Cancelled" },
  // The honest fifth. A status this page has never heard of gets a grey dot
  // and the word "Not confirmed" rather than being guessed into one of the
  // four — a cancelled class shown azure is a student turning up to nothing.
  muted: { fill: "var(--ac-ink-3)", dot: "idle", label: "Not confirmed" },
};

/**
 * The student's word for a status.
 *
 * `requested` is a `DemoBooking` that has no agreed time yet; the rest are
 * `TeachingSession.status`. Anything unrecognised reads "Class", which is true
 * of every row in the table.
 */
const WORDS: Record<string, string> = {
  scheduled: "Scheduled",
  confirmed: "Scheduled",
  completed: "Done",
  cancelled: "Cancelled",
  no_show: "Missed",
  rescheduled: "Moved",
  requested: "Awaiting a time",
};

const word = (status: string): string => WORDS[status] ?? "Class";

/** At most three dots in a 51px column; the rest are counted. */
const DOT_CAP = 3;

export function WeekStrip({ days }: { days: readonly WeekDay[] }) {
  const tones = new Set<ClassTone>();
  for (const day of days) for (const klass of day.classes) tones.add(klass.tone);

  return (
    <div>
      <ul className="grid grid-cols-7 gap-0.5">
        {days.map((day) => {
          const shown = day.classes.slice(0, DOT_CAP);
          const hidden = day.classes.length - shown.length;

          return (
            <li
              key={day.date}
              className="min-w-0 rounded-[var(--ac-radius-sm)] px-0.5 py-2 text-center"
              style={day.isToday ? { background: "var(--ac-surface-2)" } : undefined}
            >
              <span aria-hidden className="block">
                <span
                  className="block text-[length:var(--ac-text-xs)] font-semibold uppercase"
                  style={{ color: day.isToday ? "var(--ac-navy-700)" : "var(--ac-ink-3)" }}
                >
                  {day.letter}
                </span>
                <span
                  className="ac-num mx-auto mt-1 flex size-8 items-center justify-center rounded-full tabular-nums font-bold"
                  style={
                    day.isToday
                      ? { background: "var(--st-hero)", color: "var(--st-hero-ink)" }
                      : { color: "var(--ac-ink)" }
                  }
                >
                  {day.dayOfMonth}
                </span>
                <span className="mt-2 flex h-4 items-center justify-center gap-[3px]">
                  {day.classes.length === 0 ? (
                    <span
                      className="block h-[2px] w-2.5 rounded-full"
                      style={{ background: "var(--ac-line-strong)" }}
                    />
                  ) : (
                    shown.map((klass) => (
                      <span
                        key={klass.id}
                        title={`${klass.subject} · ${klass.time} · ${word(klass.status)}`}
                        className="block size-2 shrink-0 rounded-full"
                        style={{ background: TONES[klass.tone].fill }}
                      />
                    ))
                  )}
                  {hidden > 0 && (
                    <span
                      className="ac-num text-[length:var(--ac-text-xs)] leading-none"
                      style={{ color: "var(--ac-ink-3)" }}
                    >
                      +{hidden}
                    </span>
                  )}
                </span>
              </span>

              {/* What a screen reader actually reads for this column. */}
              <span className="sr-only">
                {day.weekday} {day.dayOfMonth}
                {day.isToday ? " (today)" : ""}:{" "}
                {day.classes.length === 0
                  ? "no classes."
                  : day.classes
                      .map((klass) => `${klass.subject} at ${klass.time}, ${word(klass.status)}`)
                      .join("; ") + "."}
              </span>
            </li>
          );
        })}
      </ul>

      {tones.size > 0 && (
        <div
          className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-line)" }}
        >
          {(Object.keys(TONES) as ClassTone[])
            .filter((tone) => tones.has(tone))
            .map((tone) => (
              <StatusDot key={tone} tone={TONES[tone].dot} label={TONES[tone].label} />
            ))}
        </div>
      )}
    </div>
  );
}

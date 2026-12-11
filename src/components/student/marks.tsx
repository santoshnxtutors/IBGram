/**
 * Student dashboard — marks.
 *
 * Most marks are shared with the console (`@/components/marks`) and pass
 * through unchanged. Four are drawn for the student surface instead
 * (docs/designstudent.md §4.3):
 *
 * - `TrackMeter` is 8px with rounded ends, not a 3px hairline a parent over
 *   fifty cannot see. The fill is the text-safe azure, so the bar clears 3:1
 *   against its track (WCAG 1.4.11).
 * - `StatusDot` is 8px, not 6px.
 * - `BandStrip` fills in one hue — the progress azure — rather than red,
 *   orange or green by band. A 15-year-old reading a red bar beside their
 *   name reads a verdict; the band number and the topic count already carry
 *   the meaning, and one hue matches the Shelf on Home.
 * - `TutorChip` shows a face big enough to recognise.
 */
export {
  Spine,
  Money,
  Ref,
  Timestamp,
  Delta,
  PersonChip,
  formatMoney,
  formatRelative,
} from "@/components/marks";
export type { SpineState, DotTone } from "@/components/marks";

export { Countdown } from "@/components/tutor";

import type { DotTone } from "@/components/marks";
import { cn } from "@/lib/utils";
import { Face } from "./face";

/** A filled bar, 8px, with its number always shown beside it by the caller. */
export function TrackMeter({
  value,
  max = 100,
  tone = "info",
  className,
}: {
  value: number;
  max?: number;
  tone?: "info" | "ok" | "warn" | "danger";
  className?: string;
}) {
  const ratio = Number.isFinite(value) && Number.isFinite(max) && max > 0 ? (value / max) * 100 : 0;
  const pct = Math.max(0, Math.min(100, ratio));
  const fill = {
    info: "var(--st-progress)",
    ok: "var(--st-done)",
    warn: "var(--st-go)",
    danger: "var(--ac-danger)",
  }[tone];

  return (
    <span
      className={cn("block h-2 w-full overflow-hidden rounded-full", className)}
      style={{ background: "var(--st-progress-track)" }}
      role="img"
      aria-label={`${Math.round(pct)}%`}
    >
      <span
        className="block h-full rounded-full transition-[width] duration-500"
        style={{ width: `${pct}%`, background: fill }}
      />
    </span>
  );
}

/** A dot with its word. The word carries the meaning; the dot is the glance. */
export function StatusDot({ tone = "idle", label }: { tone?: DotTone; label: string }) {
  const colour = {
    idle: "var(--ac-ink-3)",
    info: "var(--st-progress)",
    ok: "var(--st-done)",
    warn: "var(--st-go)",
    danger: "var(--ac-danger)",
  }[tone];

  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: colour }} />
      <span style={{ color: "var(--ac-ink-2)" }}>{label}</span>
    </span>
  );
}

/** Seven cells filled to the band, in one hue, with the figure beside them. */
export function BandStrip({
  band,
  label,
  className,
}: {
  band: number;
  label?: string;
  className?: string;
}) {
  const safe = Number.isFinite(band) ? band : 0;
  const filled = Math.max(0, Math.min(7, Math.round(safe)));

  return (
    <span
      className={cn("inline-flex items-center gap-2.5", className)}
      role="img"
      aria-label={`${label ? `${label}: ` : ""}band ${filled} of 7`}
    >
      <span aria-hidden className="inline-flex gap-[3px]">
        {Array.from({ length: 7 }, (_, index) => (
          <span
            key={index}
            className="h-3.5 w-2 rounded-[3px]"
            style={{ background: index < filled ? "var(--st-progress)" : "var(--st-progress-track)" }}
          />
        ))}
      </span>
      <span className="ac-num font-bold" style={{ color: "var(--ac-ink)" }}>
        {filled}
      </span>
    </span>
  );
}

/** A face (or initials) and a name, with an optional second line. */
export function PersonFace({
  name,
  detail,
  photoUrl,
  size = 36,
  onDark = false,
}: {
  name: string;
  detail?: string;
  photoUrl?: string | null;
  size?: 28 | 36 | 44 | 56;
  /** On the navy hero: a translucent disc and white type. */
  onDark?: boolean;
}) {
  const initials = (name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span className="inline-flex min-w-0 items-center gap-3">
      <Face photoUrl={photoUrl} initials={initials} size={size} onDark={onDark} />
      <span className="min-w-0">
        <span
          className="block truncate font-semibold"
          style={{ color: onDark ? "var(--st-hero-ink)" : "var(--ac-ink)" }}
        >
          {name || "Unknown"}
        </span>
        {detail && (
          // Wraps rather than truncates: an email or a long IB subject name
          // is the detail, and at 360px "…" would hide the part that matters.
          <span
            className="block text-[length:var(--ac-text-sm)] [overflow-wrap:anywhere]"
            style={{ color: onDark ? "var(--st-hero-ink-2)" : "var(--ac-ink-3)" }}
          >
            {detail}
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * The §4.5 attainment band — the one place the 7-segment IB strip survives,
 * "because here it means exactly what it says".
 *
 * ```
 * Mathematics AA HL    ▐█▌▐█▌▐█▌▐█▌▐█▌▐ ▌▐ ▌   Band 5    14 of 19 topics
 * ```
 *
 * Three facts in one row, and the order matters: the subject is what the
 * student recognises, the strip is the glance, and the topic count is the
 * thing that makes the band credible rather than a mood ring. Everything
 * else on this dashboard — attendance, package usage, profile completeness —
 * uses `TrackMeter`, because a 7-segment strip is a lossy way to show 63%.
 *
 * `topicsTotal` of 0 means the syllabus map for that subject has not been
 * loaded yet. That renders as the band alone rather than as "0 of 0", which
 * reads as a student who has covered nothing.
 */
export function AttainmentBand({
  subject,
  band,
  topicsCovered,
  topicsTotal,
  className,
}: {
  subject: string;
  /** 1–7. Out-of-range and NaN are clamped by `BandStrip`. */
  band: number;
  topicsCovered?: number;
  topicsTotal?: number;
  className?: string;
}) {
  const hasTopics =
    Number.isFinite(topicsTotal) && (topicsTotal ?? 0) > 0 && Number.isFinite(topicsCovered);

  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2.5", className)}
      // The row is the unit a screen reader should read, so the parts are not
      // three separate announcements with no relationship between them.
      role="group"
      aria-label={`${subject}: band ${Math.max(0, Math.min(7, Math.round(band)))} of 7${
        hasTopics ? `, ${topicsCovered} of ${topicsTotal} topics covered` : ""
      }`}
    >
      {/* Wraps rather than truncates: "Mathematics: Analysis and Approaches HL" is the whole point of the row. */}
      <span className="min-w-0 flex-1 basis-48 font-semibold" style={{ color: "var(--ac-ink)" }}>
        {subject}
      </span>
      <BandStrip band={band} className="shrink-0" />
      {hasTopics && (
        <span className="ac-num shrink-0 tabular-nums text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {topicsCovered} of {topicsTotal} topics
        </span>
      )}
    </div>
  );
}

/**
 * A tutor, as a student recognises one: a face, a name, and the subject they
 * teach *this* student.
 *
 * `PersonChip` already does face-plus-two-lines, so this is its student
 * wrapper rather than a fourth avatar implementation in the repo. The one
 * thing it adds is that `subject` is the detail line — on the student side a
 * tutor without their subject is "Priya Menon", which is not enough to tell
 * two tutors apart on a Tuesday.
 */
export function TutorChip({
  name,
  subject,
  photoUrl,
  className,
  onDark,
}: {
  name: string;
  subject?: string | null;
  photoUrl?: string | null;
  className?: string;
  onDark?: boolean;
}) {
  return (
    <span className={cn("inline-flex min-w-0", className)}>
      <PersonFace name={name} detail={subject ?? undefined} photoUrl={photoUrl} onDark={onDark} />
    </span>
  );
}

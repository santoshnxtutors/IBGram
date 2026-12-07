/**
 * Student dashboard — marks.
 *
 * studentplan.md §6: "Shared with the teacher dashboard where identical:
 * `Spine`, `TrackMeter`, `MetricRail`, `WorkColumn`, `StatusDot`, `Money`,
 * `Countdown`. One implementation, two surfaces."
 *
 * So this file is a seam, not a second copy. The marks live in
 * `app/admin/_ui/marks` and are already covered by that folder's tests; when
 * they move to a neutral path, this one line changes and nothing else does.
 */
export {
  Spine,
  BandStrip,
  TrackMeter,
  StatusDot,
  Money,
  Ref,
  Timestamp,
  Delta,
  PersonChip,
  formatMoney,
  formatRelative,
} from "@/app/admin/_ui/marks";
export type { SpineState, DotTone } from "@/app/admin/_ui/marks";

export { Countdown } from "@/components/tutor";

import { BandStrip, PersonChip } from "@/app/admin/_ui/marks";
import { cn } from "@/lib/utils";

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
      <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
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
}: {
  name: string;
  subject?: string | null;
  photoUrl?: string | null;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0", className)}>
      <PersonChip name={name} detail={subject ?? undefined} photoUrl={photoUrl} />
    </span>
  );
}

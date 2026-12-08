"use client";

import Link from "next/link";

import { StatusDot, TrackMeter, tutorButton } from "@/components/tutor";
import {
  PUBLISH_THRESHOLD,
  assessProfile,
  type ProfileSnapshot,
} from "@/lib/tutor/profile-completeness";

/**
 * The live completeness track, under the profile's title.
 *
 * It recomputes on every keystroke because that is the whole point: a tutor
 * typing their introduction should watch the number move, not save, reload and
 * then find out. `assessProfile` is pure and cheap, so this is just a render.
 *
 * It names the ONE field that would move the number most, rather than listing
 * everything missing. A list of ten chores is a thing to do later; "your
 * introduction is worth 14%" is a thing to do now.
 *
 * `profile-completeness` is pure — no Prisma, no `server-only` — so importing
 * it into a client component is safe.
 */

type Props = {
  ibSubjects: readonly string[];
  igcseSubjects: readonly string[];
  /** The level typed beside each subject, keyed "IB:Physics" / "IGCSE:Biology". */
  subjectLevels: Readonly<Record<string, string>>;
  curricula: { ib: boolean; igcse: boolean };
  city: string;
  areas: string;
  sectors: string;
  societies: string;
  modes: readonly string[];
  languages: readonly string[];
  /** A STRING, straight from the input. Never parsed, never compared. */
  rate: string;
  experience: string;
  education: string;
  bio: string;
  about: string;
  avatarUrl: string | null;
  slug: string;
  published: boolean;
};

const countList = (value: string) => value.split(",").filter((part) => part.trim()).length;

/**
 * The level typed beside the subject, or one carried in an older name
 * ("Mathematics AA HL"). The picker's names carry none, so without the level
 * field no subject could ever count as done — and no profile could publish.
 */
const levelOf = (levels: Props["subjectLevels"], key: string, name: string) =>
  levels[key]?.trim() || (/\b(HL|SL)\b/.exec(name)?.[0] ?? null);

export function toSnapshot(props: Props): ProfileSnapshot {
  const bio = props.bio.trim();
  const about = props.about.trim();
  return {
    subjects: [
      ...props.ibSubjects.map((name) => ({ name, level: levelOf(props.subjectLevels, `IB:${name}`, name) })),
      ...props.igcseSubjects.map((name) => ({ name, level: levelOf(props.subjectLevels, `IGCSE:${name}`, name) })),
    ],
    curricula: [props.curricula.ib ? "IB" : "", props.curricula.igcse ? "IGCSE" : ""].filter(Boolean),
    locationCount:
      (props.city.trim() ? 1 : 0) + countList(props.areas) + countList(props.sectors) + countList(props.societies),
    modes: [...props.modes],
    languages: [...props.languages],
    // Presence only. The rate never becomes a number anywhere on this path.
    hourlyRate: props.rate.trim() || null,
    experienceYears: props.experience.trim() === "" ? null : Number(props.experience),
    education: props.education.trim() || null,
    // The longer of the two, as the server's publish check reads it: a short
    // bio must not hide a full "about" from the track.
    intro: (about.length > bio.length ? about : bio) || null,
    assetCount: props.avatarUrl ? 1 : 0,
  };
}

export function Completeness(props: Props) {
  const verdict = assessProfile(toSnapshot(props));

  // The heaviest unfinished field: what to do next, rather than everything left.
  const next = verdict.fields
    .filter((field) => !field.done)
    .sort((a, b) => b.weight - a.weight)[0];

  const tone = verdict.canPublish ? "ok" : verdict.percent >= PUBLISH_THRESHOLD / 2 ? "info" : "warn";

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="flex items-baseline gap-2">
          <span className="ac-num text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
            {verdict.percent}%
          </span>
          <span className="ac-section">complete</span>
        </span>
        <StatusDot
          tone={verdict.canPublish ? "ok" : "warn"}
          label={verdict.canPublish ? "Ready to publish" : `${PUBLISH_THRESHOLD}% needed to publish`}
        />
      </div>

      <TrackMeter value={verdict.percent} max={100} tone={tone} />

      <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
        {verdict.summary}
        {next?.hint && <> {next.hint}</>}
      </p>

      {props.published && props.slug && (
        <p>
          <Link
            href={`/tutor-profile/${props.slug}/`}
            target="_blank"
            rel="noreferrer"
            {...tutorButton("ghost")}
          >
            Preview as a visitor
          </Link>
        </p>
      )}
    </div>
  );
}

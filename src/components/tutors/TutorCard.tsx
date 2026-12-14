"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, BadgeCheck, Check, Clock, Globe, Home, MapPin, Monitor, Star } from "lucide-react";
import { ALL_COUNTRIES, countryFlagSrc, coversAllCountries, getCountryByCode } from "@/lib/countries";
import Image from "next/image";
export type TutorCardProfile = {
  id: number | string;
  slug?: string;
  name: string;
  subject: string;
  grade: string;
  rating: number;
  reviews: number;
  experience: string;
  image: string;
  tags: string[];
  accent: string;
  curriculum?: "IB" | "IGCSE" | "Both";
  curriculums?: Array<"IB" | "IGCSE">;
  subjectLevels?: string[];
  primaryCity?: string;
  availableAreas?: string[];
  homeTutoringAvailable?: boolean;
  onlineTutoringAvailable?: boolean;
  hybridTutoringAvailable?: boolean;
  displayModes?: string[];
  /** ISO alpha-2 codes, or ["all"]. */
  countriesCovered?: string[];
};

type TutorCardProps = {
  tutor: TutorCardProfile;
  selectedForCompare: boolean;
  onCompareToggle: (id: number | string) => void;
  onOpen: (tutor: TutorCardProfile) => void;
  layoutNamespace?: string;
  ctaLabel?: string;
  className?: string;
};

function formatRating(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function getCurriculumLine(tutor: TutorCardProfile) {
  const curriculum = tutor.curriculums?.length ? tutor.curriculums.join(" + ") : tutor.curriculum;
  const levels = tutor.subjectLevels?.slice(0, 2).join(", ");
  return [curriculum, levels].filter(Boolean).join(" | ");
}

function getModeLine(tutor: TutorCardProfile) {
  // Show exactly what the admin saved when present; otherwise fall back to the
  // home/online/hybrid availability flags.
  if (tutor.displayModes?.length) return tutor.displayModes.join(" / ");
  return [
    tutor.homeTutoringAvailable ? "Home" : null,
    tutor.onlineTutoringAvailable ? "Online" : null,
    tutor.hybridTutoringAvailable ? "Hybrid" : null,
  ]
    .filter(Boolean)
    .join(" / ");
}

function getLocationLine(tutor: TutorCardProfile) {
  return [tutor.primaryCity, tutor.availableAreas?.[0]].filter(Boolean).join(", ");
}

/**
 * Country coverage for the card: at most two named countries plus a "+N" chip,
 * or a single "All countries" chip when the tutor covers everywhere.
 */
function getCountryChips(tutor: TutorCardProfile): { code: string; label: string }[] {
  const codes = tutor.countriesCovered ?? [];
  if (codes.length === 0) return [];
  if (coversAllCountries(codes)) return [{ code: ALL_COUNTRIES, label: "All countries" }];

  const named = codes
    .map((code) => getCountryByCode(code))
    .filter((country): country is NonNullable<typeof country> => Boolean(country));
  const shown = named.slice(0, 2).map((country) => ({ code: country.code, label: country.name }));
  if (named.length > shown.length) {
    shown.push({ code: "", label: `+${named.length - shown.length} more` });
  }
  return shown;
}

export function TutorCard({
  tutor,
  selectedForCompare,
  onCompareToggle,
  onOpen,
  layoutNamespace,
  ctaLabel = "Check availability",
  className = "",
}: TutorCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const scopedId = layoutNamespace ? `${layoutNamespace}-${tutor.id}` : `${tutor.id}`;
  const curriculumLine = getCurriculumLine(tutor);
  const countryChips = getCountryChips(tutor);
  const modeLine = getModeLine(tutor);
  const locationLine = getLocationLine(tutor);
  const tags = tutor.tags.slice(0, 3);
  const wrap = "min-w-0 break-words";

  return (
    <motion.div
      layoutId={`card-${scopedId}`}
      onClick={() => onOpen(tutor)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(tutor);
        }
      }}
      role="button"
      tabIndex={0}
      className={`group h-full min-w-0 cursor-pointer rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 focus-visible:ring-offset-2 ${className}`}
    >
      <article className="relative flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgba(19,37,74,0.04),0_8px_24px_-12px_rgba(19,37,74,0.12)] transition-[transform,box-shadow,border-color] duration-300 group-hover:-translate-y-1 group-hover:border-primary/30 group-hover:shadow-[0_2px_4px_rgba(19,37,74,0.05),0_20px_40px_-16px_rgba(28,71,168,0.28)]">
        {/* A thin brand bar that lights up on hover; nothing else moves. */}
        <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-primary via-primary/70 to-secondary opacity-0 transition-opacity duration-300 group-hover:opacity-100" />

        <div className="flex min-w-0 flex-1 flex-col p-5 sm:p-6">
          <div className="flex min-w-0 items-start gap-4">
            <motion.div
              layoutId={`avatar-${scopedId}`}
              className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent ring-4 ring-accent sm:size-[72px]"
            >
              {tutor.image && !imageFailed ? (
                <Image
                  src={tutor.image}
                  alt={tutor.name}
                  fill
                  sizes="(max-width: 640px) 64px, 72px"
                  loading="lazy"
                  decoding="async"
                  onError={() => setImageFailed(true)}
                  className="absolute inset-0 size-full object-cover"
                />
              ) : (
                <span className="text-2xl font-bold text-primary">{tutor.name.charAt(0)}</span>
              )}
            </motion.div>

            <div className="min-w-0 flex-1 pt-1">
              <motion.h3
                layoutId={`name-${scopedId}`}
                className="flex min-w-0 items-start gap-1.5 text-[1.0625rem] font-bold leading-snug tracking-tight text-foreground transition-colors group-hover:text-primary sm:text-lg"
              >
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{tutor.name}</span>
                <BadgeCheck aria-label="Verified" className="mt-[3px] size-[18px] shrink-0 fill-primary text-card" />
              </motion.h3>
              <motion.p layoutId={`subject-${scopedId}`} className={`mt-0.5 text-sm font-medium text-foreground/75 ${wrap}`}>
                {tutor.subject}
              </motion.p>
              {curriculumLine ? (
                <p className="mt-2 inline-flex max-w-full rounded-md bg-accent px-2 py-0.5 text-[11px] font-semibold tracking-wide text-primary">
                  <span className={wrap}>{curriculumLine}</span>
                </p>
              ) : null}
            </div>
          </div>

          {/* Rating and experience as one two-cell strip, so every card lines up. */}
          <motion.dl
            layoutId={`stats-${scopedId}`}
            className="no-accent-cycle mt-5 grid grid-cols-2 divide-x divide-border overflow-hidden rounded-xl bg-muted/60 ring-1 ring-inset ring-border/70"
          >
            {/**
              * A rating when there is one; "New" when there is not. Most tutors
              * have no review yet, and "0 ★" reads as the worst score rather than
              * "not rated". A rating is never invented: operators set
              * Tutor.rating in the admin and it shows here.
              */}
            <div className="px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">{tutor.rating > 0 ? "Rating" : "On IB Gram"}</dt>
              <dd className="mt-0.5 flex items-center gap-1 text-[15px] font-bold text-foreground">
                {tutor.rating > 0 ? (
                  <>
                    {formatRating(tutor.rating)}
                    <Star className="size-4 fill-secondary text-secondary" />
                  </>
                ) : (
                  "New tutor"
                )}
              </dd>
            </div>
            <div className="px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">Experience</dt>
              <dd className="mt-0.5 flex items-center gap-1.5 text-[15px] font-bold text-foreground">
                <Clock className="size-3.5 text-primary" />
                {tutor.experience || "—"}
              </dd>
            </div>
          </motion.dl>

          <ul className="mt-5 space-y-2.5 text-sm text-foreground/80">
            {locationLine ? (
              <li className="flex min-w-0 items-start gap-2.5">
                <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className={wrap}>{locationLine}</span>
              </li>
            ) : null}
            {modeLine ? (
              <li className="flex min-w-0 items-start gap-2.5">
                {tutor.homeTutoringAvailable ? (
                  <Home className="mt-0.5 size-4 shrink-0 text-primary" />
                ) : (
                  <Monitor className="mt-0.5 size-4 shrink-0 text-primary" />
                )}
                <span className={wrap}>{modeLine}</span>
              </li>
            ) : null}
            {countryChips.length > 0 ? (
              <li className="flex min-w-0 items-start gap-2.5">
                <Globe className="mt-1 size-4 shrink-0 text-primary" />
                <span className="flex min-w-0 flex-wrap gap-1.5">
                  {countryChips.map((chip) => (
                    <span
                      key={chip.label}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground"
                    >
                      {chip.code && chip.code !== ALL_COUNTRIES ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={countryFlagSrc(chip.code)} alt="" width={14} height={14} className="size-3.5 rounded-full object-cover" />
                      ) : null}
                      {chip.label}
                    </span>
                  ))}
                </span>
              </li>
            ) : null}
          </ul>

          {/* Tags sit at the foot of the body, so cards of unequal content still end level. */}
          {tags.length > 0 ? (
            <div className="mt-auto flex flex-wrap gap-1.5 pt-5">
              {tags.map((tag) => (
                <span key={tag} className="rounded-md bg-muted px-2 py-1 text-xs font-medium text-foreground/75">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onCompareToggle(tutor.id);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            aria-pressed={selectedForCompare}
            aria-label={`Compare ${tutor.name}`}
            className={`inline-flex h-9 items-center gap-2 rounded-full pl-1.5 pr-3 text-[13px] font-semibold transition-colors ${
              selectedForCompare ? "bg-primary/10 text-primary" : "text-foreground/70 hover:bg-muted hover:text-foreground"
            }`}
          >
            <span
              className={`flex size-5 items-center justify-center rounded-md border-2 transition-colors ${
                selectedForCompare ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"
              }`}
            >
              <Check className={`size-3 ${selectedForCompare ? "opacity-100" : "opacity-0"}`} strokeWidth={3.5} />
            </span>
            Compare
          </button>
          <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-[13px] font-semibold text-primary-foreground shadow-sm shadow-primary/20 transition-colors group-hover:bg-primary/90">
            {ctaLabel}
            <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
          </span>
        </div>
      </article>
    </motion.div>
  );
}


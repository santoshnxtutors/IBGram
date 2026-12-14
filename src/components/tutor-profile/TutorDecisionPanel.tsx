"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, BadgeCheck, CalendarClock, Clock, Laptop, MapPin, MessageCircle, Star } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import { WhatsAppIcon } from "@/components/icons/WhatsAppIcon";
import { BookDemoModal } from "@/components/booking/BookDemoModal";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
import { getStoredReturnTo, storeLegacyReturnToFromUrl } from "@/lib/return-to";
import { openTutorMessage } from "@/lib/tutor-message";
import type { Tutor } from "@/lib/tutor-data";
import type { TutorPricing } from "@/app/tutor-profile/[id]/pricing";

/**
 * The decision, above the fold.
 *
 * The page this replaces opened with a photo, a rate with no plan attached and
 * nine screens of prose, and the owner's verdict was that a parent "cannot see
 * what they need". So the order here is the order a parent reads in: who this
 * is, where and how they teach, what it costs, and the two things they can do
 * about it. Everything else moved below `TutorProfileDetails`.
 *
 * Every figure is a real column. A tutor with no rating shows that they have
 * no rating; a tutor with no `hourlyRate` shows the demo button and a sentence
 * saying paid booking is not available, because a zero price is worse than no
 * price — somebody will click it.
 */
export function TutorDecisionPanel({
  tutor,
  pricing,
  checkoutBase,
}: {
  tutor: Tutor;
  pricing: TutorPricing;
  /** `/payment/?tutor=<slug>`, built on the server so the slug is the canonical one. */
  checkoutBase: string;
}) {
  const router = useRouter();
  const { user } = useCurrentUser();
  const [demoOpen, setDemoOpen] = useState(false);

  useEffect(() => {
    storeLegacyReturnToFromUrl("tutor-profile", ["/tutor-profile"]);
    // The old profile left the body locked when a modal unmounted mid-animation.
    document.body.style.overflow = "unset";
    document.body.style.position = "";
    document.body.style.width = "";
    document.body.style.top = "";
  }, []);

  // A demo writes a DemoBooking against the signed-in student, so a guest logs
  // in first and comes straight back here.
  const handleBookDemo = () => {
    if (!user) {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      router.push(`/login/?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setDemoOpen(true);
  };

  const handleBack = () => {
    const stored = getStoredReturnTo("tutor-profile", ["/tutor-profile"]);
    if (stored) {
      router.push(stored);
      return;
    }
    if (window.history.length > 1) {
      router.back();
      return;
    }
    router.push("/tutors/");
  };

  const firstName = tutor.name.split(" ")[0] ?? tutor.name;
  const teaches = teachingLines(tutor);
  const modes = serviceModes(tutor);
  const place = [tutor.primaryCity, tutor.stateName].filter(Boolean).join(", ");
  const areas = tutor.availableAreas.filter(Boolean).slice(0, 6);

  return (
    <section className="border-b border-border bg-card/30">
      <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-12">
        <button
          type="button"
          onClick={handleBack}
          className="group mb-6 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-4 transition-transform group-hover:-translate-x-1" />
          Back
        </button>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:gap-12">
          {/* 1 + 2 — who, and where/how */}
          <div className="min-w-0">
            <div className="flex items-start gap-4 sm:gap-5">
              <PersonAvatar src={tutor.image} name={tutor.name} className="size-20 text-2xl sm:size-24 sm:text-3xl" />
              <div className="min-w-0 flex-1">
                <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-black leading-tight tracking-tight text-foreground sm:text-3xl md:text-4xl">
                  <span className="min-w-0 break-words">{tutor.name}</span>
                  {tutor.verified ? (
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-[13px] font-semibold leading-none tracking-normal text-primary">
                      <BadgeCheck className="size-4" aria-hidden="true" />
                      Verified
                    </span>
                  ) : null}
                </h1>
                <p className="mt-2 text-base font-semibold text-muted-foreground">
                  {tutor.subject} tutor{tutor.grade ? ` · ${tutor.grade}` : ""}
                </p>

                <dl className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                  {/**
                    * The rating appears only when there IS one.
                    *
                    * Measured on production: 48% of published tutors have any
                    * review at all. The other half used to get a filled star
                    * beside the words "Not rated yet" — and a star next to a
                    * disclaimer does not read as "new", it reads as a rating
                    * somebody has seen and is apologising for.
                    *
                    * Saying nothing is accurate and is also stronger: the two
                    * facts beside it (experience, reply time) are populated
                    * for essentially every tutor, so the row never looks
                    * empty, it just looks shorter.
                    *
                    * Both numbers, too: `rating` is typed by an operator and
                    * `reviews` counts published reviews, so a typed 4.9 with
                    * none behind it read "4.9 from 0 reviews".
                    */}
                  {tutor.rating > 0 && tutor.reviews > 0 ? (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Star className="size-4 shrink-0 fill-current text-primary" aria-hidden="true" />
                      <dt className="sr-only">Rating</dt>
                      <dd className="font-semibold text-foreground">
                        {tutor.rating.toFixed(1)}
                        <span className="font-medium text-muted-foreground">
                          {" "}
                          from {tutor.reviews} {tutor.reviews === 1 ? "review" : "reviews"}
                        </span>
                      </dd>
                    </div>
                  ) : null}

                  {tutor.experience ? (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <dt className="sr-only">Experience</dt>
                      <dd className="font-semibold text-foreground">{tutor.experience} experience</dd>
                    </div>
                  ) : null}

                  {tutor.responseTime ? (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <MessageCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <dt className="sr-only">Replies in</dt>
                      <dd className="min-w-0 truncate font-semibold text-foreground">Replies {tutor.responseTime}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            </div>

            {/* One list instead of a 2-column card grid: an odd number of rows left a hole. */}
            <dl className="mt-6 divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">
              {teaches.map((line) => (
                <div key={line.label} className="grid gap-1 px-4 py-3.5 sm:grid-cols-[9.5rem_1fr] sm:gap-6 sm:px-5 sm:py-4">
                  <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground sm:pt-0.5">{line.label}</dt>
                  <dd className="min-w-0 text-sm font-semibold leading-relaxed text-foreground [overflow-wrap:anywhere]">{line.value}</dd>
                </div>
              ))}
              <div className="grid gap-1 px-4 py-3.5 sm:grid-cols-[9.5rem_1fr] sm:gap-6 sm:px-5 sm:py-4">
                <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground sm:pt-0.5">
                  <MapPin className="size-3.5" aria-hidden="true" />
                  Based in
                </dt>
                <dd className="min-w-0 text-sm">
                  <span className="font-semibold text-foreground">
                    {place || <span className="font-medium text-muted-foreground">City not listed</span>}
                  </span>
                  {areas.length > 0 ? (
                    <span className="mt-1 block font-medium leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                      Also teaches around {areas.join(", ")}
                    </span>
                  ) : null}
                </dd>
              </div>
              <div className="grid gap-1 px-4 py-3.5 sm:grid-cols-[9.5rem_1fr] sm:gap-6 sm:px-5 sm:py-4">
                <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground sm:pt-0.5">
                  <Laptop className="size-3.5" aria-hidden="true" />
                  Teaches
                </dt>
                <dd className="min-w-0 text-sm font-semibold text-foreground">{modes}</dd>
              </div>
            </dl>
          </div>

          {/* 3 + 4 — what it costs, and the two things to do about it */}
          <div className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            <TutorPlans
              pricing={pricing}
              checkoutBase={checkoutBase}
              onBookDemo={handleBookDemo}
              firstName={firstName}
              responseTime={tutor.responseTime?.trim() || undefined}
            />

            <button
              type="button"
              onClick={() => openTutorMessage(tutor)}
              className="group mt-3 inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-border bg-card text-[15px] font-semibold text-foreground shadow-[0_1px_2px_rgba(11,21,48,0.05)] transition-colors hover:border-[#25D366] hover:text-[#0b6b3a]"
            >
              <span className="grid size-6 place-items-center rounded-full bg-[#25D366] text-white">
                <WhatsAppIcon className="size-3.5" />
              </span>
              Ask a question on WhatsApp
            </button>
          </div>
        </div>
      </div>

      <BookDemoModal
        open={demoOpen}
        onClose={() => setDemoOpen(false)}
        tutorId={String(tutor.id)}
        tutorName={tutor.name}
        defaultSubject={tutor.subject}
        defaultBoard={tutor.curriculum === "IGCSE" ? "Cambridge IGCSE" : tutor.curriculum === "IB" ? "IB (DP)" : undefined}
      />
    </section>
  );
}

/**
 * The price, and the buy.
 *
 * The cards are `quoteAllPlans()` output, already formatted by the loader.
 * Nothing here multiplies; the per-lesson figure is the one the quote derived.
 */
function TutorPlans({
  pricing,
  checkoutBase,
  onBookDemo,
  firstName,
  responseTime,
}: {
  pricing: TutorPricing;
  checkoutBase: string;
  onBookDemo: () => void;
  firstName: string;
  /** The tutor's own stated reply time. Shown as theirs, never as a platform stat. */
  responseTime?: string;
}) {
  const packages = pricing.plans;
  const [mode, setMode] = useState<"direct" | "package">("direct");
  const [selected, setSelected] = useState(packages[1]?.id ?? packages[0]?.id ?? "");
  const direct = mode === "direct";
  const chosen = packages.find((plan) => plan.id === selected) ?? packages[0] ?? null;
  // "See in $": swaps every figure for the server-converted USD one, and the
  // checkout link carries `cur=USD` so the price paid is the price shown.
  const [inUsd, setInUsd] = useState(false);
  const usd = inUsd ? pricing.usd : null;
  const total = (plan: (typeof packages)[number]) => usd?.plans[plan.id]?.total ?? plan.total;
  const perSession = (plan: (typeof packages)[number]) => usd?.plans[plan.id]?.perSession ?? plan.perSession;

  return (
    <div className="rounded-2xl border border-border bg-background p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-black text-foreground">What it costs</h2>
        {pricing.hourlyRate ? (
          <p className="text-sm font-semibold text-muted-foreground">{usd?.hourlyRate ?? pricing.hourlyRate} a lesson</p>
        ) : null}
      </div>
      {pricing.usd ? (
        <button
          type="button"
          onClick={() => setInUsd((value) => !value)}
          aria-pressed={inUsd}
          className="mt-1 text-xs font-bold text-primary underline-offset-2 hover:underline"
        >
          {inUsd ? `See in ${pricing.currency ?? "INR"}` : "See in $ (USD)"}
        </button>
      ) : null}

      {pricing.bookable ? (
        <>
          <div role="group" aria-label="How to pay" className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {(
              [
                ["direct", "Direct payment"],
                ["package", "Package"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                aria-pressed={mode === value}
                className={`min-h-10 rounded-lg text-sm font-bold transition-colors ${
                  mode === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {direct ? (
            <div className="mt-4 rounded-xl border border-primary bg-primary/5 p-4">
              <p className="text-sm font-bold text-foreground">Pay {firstName} directly</p>
              <p className="mt-1 text-xs font-medium leading-relaxed text-muted-foreground">
                Enter the amount you agreed with {firstName} and pay in INR, USD or your own currency.
              </p>
            </div>
          ) : null}

          <ul role="group" aria-label="Lesson plans" className={direct ? "hidden" : "mt-4 flex flex-col gap-2"}>
            {packages.map((plan) => {
              const active = chosen?.id === plan.id;
              return (
                <li key={plan.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(plan.id)}
                    aria-pressed={active}
                    className={`flex min-h-11 w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
                      active
                        ? "border-primary bg-primary/5"
                        : "border-border bg-card/40 hover:border-primary/40"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`grid size-5 shrink-0 place-items-center rounded-full border-2 ${
                        active ? "border-primary" : "border-border"
                      }`}
                    >
                      {active ? <span className="size-2.5 rounded-full bg-primary" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-foreground">{plan.name}</span>
                      <span className="block text-xs font-medium text-muted-foreground">
                        {perSession(plan)} a lesson · use within {plan.validDays} days
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-black tabular-nums text-foreground">{total(plan)}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {chosen && !direct ? (
            <p className="mt-3 text-xs font-medium leading-relaxed text-muted-foreground">
              {chosen.summary}
            </p>
          ) : null}

          <div className="mt-4 flex flex-col gap-2.5">
            <Link
              href={`${checkoutBase}&plan=${direct ? "open" : encodeURIComponent(chosen?.id ?? "")}${usd && !direct ? "&cur=USD" : ""}`}
              prefetch={false}
              className={buttonVariants({
                size: "lg",
                className: "h-12 w-full rounded-xl text-base font-black",
              })}
            >
              {direct ? `Pay ${firstName} now` : `Book ${firstName} — ${chosen ? total(chosen) : ""}`}
            </Link>
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={onBookDemo}
              className="h-12 w-full rounded-xl border-2 text-base font-black"
            >
              <CalendarClock className="size-5" aria-hidden="true" />
              Book a free demo
            </Button>
            <p className="text-center text-xs font-medium text-muted-foreground">
              {/* `responseTime` is populated for every published tutor, which is
                  what lets this promise be specific rather than a platitude.
                  "They confirm within a day" is a reason to press the button;
                  "we will be in touch" is a reason to close the tab. */}
              The demo is one lesson, free, no card.
              {firstName && responseTime ? ` ${firstName} replies ${responseTime}.` : ""}
            </p>
          </div>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm font-medium leading-relaxed text-muted-foreground">
            {pricing.unavailableReason}
          </p>
          <Button
            type="button"
            size="lg"
            onClick={onBookDemo}
            className="mt-4 h-12 w-full rounded-xl text-base font-black"
          >
            <CalendarClock className="size-5" aria-hidden="true" />
            Book a free demo
          </Button>
        </>
      )}
    </div>
  );
}

/** Only the curricula and subjects actually stored against this tutor. */
function teachingLines(tutor: Tutor): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [];

  const programmes = tutor.ibProgrammes.filter(Boolean);
  const curricula = [
    tutor.curriculums.includes("IB") ? `IB${programmes.length > 0 ? ` (${programmes.join(", ")})` : ""}` : null,
    tutor.curriculums.includes("IGCSE") ? "IGCSE" : null,
  ].filter((value): value is string => Boolean(value));
  if (curricula.length > 0) lines.push({ label: "Curricula", value: curricula.join(" · ") });

  const ib = tutor.ibSubjects.filter(Boolean);
  if (ib.length > 0) lines.push({ label: "IB subjects", value: ib.join(", ") });

  const igcse = tutor.igcseSubjects.filter(Boolean);
  if (igcse.length > 0) lines.push({ label: "IGCSE subjects", value: igcse.join(", ") });

  const levels = tutor.subjectLevels.filter(Boolean);
  if (levels.length > 0) lines.push({ label: "Levels", value: levels.join(", ") });

  return lines;
}

/**
 * Home / online / hybrid off the primary location's own booleans.
 *
 * `onlineTutoringAvailable` defaults to true in the mapper, so a tutor with no
 * location rows at all still reads as online rather than as unavailable — but
 * nothing is invented beyond that default.
 */
function serviceModes(tutor: Tutor): string {
  const modes = [
    tutor.onlineTutoringAvailable ? "Online" : null,
    tutor.homeTutoringAvailable ? "At your home" : null,
    tutor.hybridTutoringAvailable ? "Hybrid" : null,
  ].filter((mode): mode is string => Boolean(mode));
  return modes.length > 0 ? modes.join(" · ") : "Confirmed per booking";
}

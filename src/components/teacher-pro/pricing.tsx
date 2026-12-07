import Link from "next/link";
import { Check, Clock3, Sparkles } from "lucide-react";

import {
  ALWAYS_FREE,
  BEST_VALUE,
  BILLING_INTERVALS,
  EARNED_PRO_MIN_CLASSES,
  FREE,
  PLAN_DEFINITIONS,
  PRICE,
  RECOMMENDED,
  perMonth,
  savingAgainstShortest,
  type BillingInterval,
  type Feature,
} from "@/lib/tutor/subscription";

/**
 * The public Teacher Pro page's content blocks.
 *
 * Every number and every plan line is read from `@/lib/tutor/subscription` at
 * render time. Nothing here retypes a price, a limit or a free-plan feature:
 * a pricing page that drifts from the code that charges people is worse than
 * no pricing page, and the test beside this file fails if a figure is pinned.
 *
 * ## The one hand-written part, and why it is typed
 *
 * `PRO_FEATURE_COPY` is a `Record<Feature, ...>`, so adding a gate to
 * `Feature` breaks the typecheck until somebody writes the sentence a tutor
 * reads about it. That is deliberate: the alternative is a new paywall
 * shipping with no public explanation of what it is.
 *
 * `shipped` exists for the same reason: a feature is advertised as included
 * only once a tutor can actually open it, and anything else renders an "In
 * build" badge instead of being sold. Every entry is `true` today --
 * `ia-ee-document` was the last `false` one and is now Studio view 5 ("IA /
 * EE"). Keep the flag anyway: the next gate added to `Feature` will be named
 * here before it has a surface, and this is what stops it being sold early.
 */

/** Rupees with Indian digit grouping. Exported so the test asserts against PRICE, not a literal. */
export const rupees = (amount: number): string => `₹${amount.toLocaleString("en-IN")}`;

/** Exported so the test can assert every `Feature` has copy of its own. */
export const PRO_FEATURE_COPY: Record<Feature, { name: string; detail: string; shipped: boolean }> = {
  "past-papers": {
    name: "The IB past-paper library, with markschemes",
    detail: `Open a paper inside the Studio and work through it with the student in the lesson. The free plan previews ${FREE.limits.paperPreview} questions of a paper and never the markscheme — enough to judge the library before you pay for it.`,
    shipped: true,
  },
  "breakout-rooms": {
    name: "Breakout rooms in the Studio",
    detail:
      "Split a group class into smaller rooms, drop into one to listen or help, and bring everyone back to the main room.",
    shipped: true,
  },
  "unlimited-templates": {
    name: "Unlimited lesson plans",
    detail: `Write a plan once and teach from it again. The free plan keeps ${FREE.limits.templates}.`,
    shipped: true,
  },
  "unlimited-resources": {
    name: "An unlimited resources library",
    detail: `Worksheets, question sets and your own material, attached to a lesson note in one tap. The free plan keeps ${FREE.limits.resources}.`,
    shipped: true,
  },
  "ia-ee-document": {
    name: "The IA and EE workspace",
    detail:
      "Take an Internal Assessment or Extended Essay through its drafts beside the student, with the assessment criteria down the side and a word count against the real limit. Both of you type into the same draft, and each paragraph is tagged to the criterion it is working on.",
    shipped: true,
  },
};

const TERM_NOTE: Record<BillingInterval, string> = {
  half: "The shortest term, and the rate every saving here is measured against.",
  year: "Long enough to cover a full IB year, from first lesson to results day.",
  triennial: "Three years at the lowest monthly rate IBGram offers.",
};

/* -------------------------------------------------------------------------- */

export function AlwaysFree() {
  return (
    <div className="rounded-2xl border border-border bg-card p-6 md:p-8">
      <h2 className="text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
        What stays free, forever
      </h2>
      <p className="mt-3 max-w-2xl text-base font-medium leading-relaxed text-muted-foreground">
        The first thing worth knowing on a pricing page is which useful thing sits behind it. For IBGram
        the answer is none of the things you teach with. Everything below is on the free plan and stays
        there — no trial window, no card, no seat count.
      </p>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2">
        {ALWAYS_FREE.map((item) => (
          <li key={item} className="flex items-start gap-2.5 text-sm font-semibold text-foreground/90">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      <p className="mt-6 max-w-2xl text-sm font-medium leading-relaxed text-muted-foreground">
        That list is not generosity. Attendance, notes, parent reports, earnings and payouts are how you
        keep a student and how IBGram earns its commission, so charging you for them would be charging
        you for the privilege of earning us money.
      </p>
    </div>
  );
}

export function ProAdds() {
  return (
    <div>
      <h2 className="text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
        What {PLAN_DEFINITIONS.pro.label} adds
      </h2>
      <p className="mt-3 max-w-2xl text-base font-medium leading-relaxed text-muted-foreground">
        Content IBGram is billed for per tutor, storage, and Studio features you can teach without. That
        is the whole of it.
      </p>
      <ul className="mt-6 grid gap-4 md:grid-cols-2">
        {PLAN_DEFINITIONS.pro.features.map((feature) => {
          const copy = PRO_FEATURE_COPY[feature];
          return (
            <li key={feature} className="rounded-2xl border border-border bg-card p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-foreground">{copy.name}</h3>
                {!copy.shipped ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-black uppercase tracking-[0.14em] text-muted-foreground">
                    <Clock3 aria-hidden className="size-3" /> In build
                  </span>
                ) : null}
              </div>
              <p className="mt-2 text-sm font-medium leading-relaxed text-muted-foreground">{copy.detail}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The three terms and the earned-free route, as one block.
 *
 * They sit in the same grid at the same width on purpose. Teaching
 * `EARNED_PRO_MIN_CLASSES` classes in a month is the route most active tutors
 * will actually take, and putting it in a footnote under three price cards
 * would misrepresent how the plan works.
 */
export function TeacherProPricing() {
  return (
    <div>
      <h2
        id="price"
        className="scroll-mt-24 text-2xl font-extrabold tracking-tight text-foreground md:text-3xl"
      >
        Three terms, or teach {EARNED_PRO_MIN_CLASSES} classes
      </h2>
      <p className="mt-3 max-w-2xl text-base font-medium leading-relaxed text-muted-foreground">
        There is no monthly plan. {PRICE.half.label} is the shortest term, because it is the shortest time
        in which you will have actually lived with the thing before deciding about it.
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
          {BILLING_INTERVALS.map((interval) => {
            const term = PRICE[interval];
            const saving = savingAgainstShortest(interval);
            return (
              <div key={interval} className="flex flex-col rounded-2xl border border-border bg-card p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-black uppercase tracking-[0.16em] text-muted-foreground">
                    {term.label}
                  </h3>
                  {interval === RECOMMENDED ? (
                    <span className="rounded-full border border-primary/20 bg-primary/5 px-2 py-0.5 text-[11px] font-black uppercase tracking-[0.14em] text-primary">
                      Most tutors pick this
                    </span>
                  ) : null}
                  {interval === BEST_VALUE ? (
                    <span className="rounded-full border border-primary/20 bg-primary/5 px-2 py-0.5 text-[11px] font-black uppercase tracking-[0.14em] text-primary">
                      Lowest per month
                    </span>
                  ) : null}
                </div>
                <p className="mt-3 text-3xl font-extrabold tracking-tight tabular-nums text-foreground">
                  {rupees(term.amount)}
                </p>
                <p className="mt-1 text-sm font-semibold tabular-nums text-foreground/80">
                  {rupees(perMonth(interval))} a month
                </p>
                <p className="mt-2 text-sm font-medium leading-relaxed text-muted-foreground">
                  {saving > 0
                    ? `${rupees(saving)} less than paying the ${PRICE.half.label} rate for ${term.months} months.`
                    : "This is the rate the other two terms are compared against."}
                </p>
                <p className="mt-2 text-xs font-medium leading-relaxed text-muted-foreground/80">
                  {TERM_NOTE[interval]}
                </p>
              </div>
            );
          })}
        </div>

        <div className="flex flex-col rounded-2xl border border-primary/30 bg-card p-6 md:p-8">
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-3 py-1 text-xs font-black uppercase tracking-[0.16em] text-primary">
            <Sparkles aria-hidden className="size-3" /> Earn it free
          </span>
          <h3 className="mt-4 text-2xl font-extrabold tracking-tight text-foreground md:text-3xl">
            Teach {EARNED_PRO_MIN_CLASSES} classes in a month and that month is free
          </h3>
          <p className="mt-3 text-base font-medium leading-relaxed text-muted-foreground">
            Not a promotion, and nothing to claim. At the start of each month IBGram counts the paid
            classes you taught in the one before. At {EARNED_PRO_MIN_CLASSES} or more,{" "}
            {PLAN_DEFINITIONS.pro.label} is on your account for that month automatically. Fall below it and
            you are back on the free plan, which is still the whole teaching set.
          </p>
          <ul className="mt-5 space-y-2.5 text-sm font-semibold text-foreground/90">
            <li className="flex items-start gap-2.5">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>A tutor who teaches regularly can expect never to pay for this.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>
                Already paid, then earned a month? It is added to the end of your term rather than
                swallowed.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>Nothing to apply for, and nothing to cancel if you stop qualifying.</span>
            </li>
          </ul>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/join-as-tutor/"
              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-primary px-5 text-center text-sm font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Create a free tutor account
            </Link>
            <Link
              href="/ib-tutor-jobs/"
              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-border bg-card px-5 text-center text-sm font-bold text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              See IB tutoring work
            </Link>
          </div>
          <p className="mt-4 text-xs font-medium leading-relaxed text-muted-foreground/80">
            Card payment for {PLAN_DEFINITIONS.pro.label} is not switched on yet, so the prices above are
            what a term will cost rather than something you can buy today. The earned month is the route
            that works right now, and it is the one most teaching tutors end up on anyway.
          </p>
        </div>
      </div>
    </div>
  );
}

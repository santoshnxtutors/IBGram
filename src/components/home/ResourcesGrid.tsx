import type { CSSProperties } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Booklet } from "@/components/resources/Booklet";

/**
 * The Resources shelf under the hero, on the homepage and thousands of tutor pages: a deck of the
 * shop's own booklet covers, so it reads as the same shop as /resources/. Phones swipe through it
 * one card at a time; wider screens lay it out as a bento led by the newest course. No hooks (a
 * client page renders it too) and no prices: those live on the product pages, in the buyer's currency.
 */

type Cover = { kind: string; code: string; label: string };
type Card = { programme: string; title: string; desc: string; href: string; cover: Cover; meta: string[] };
type Feature = {
  eyebrow: string;
  title: string;
  desc: string;
  href: string;
  stats: string[];
  /** Front first. The stack climbs to the right, so each booklet's code shows on its top strip. */
  stack: Omit<Cover, "label">[];
  links?: { label: string; href: string }[];
};
type Library = {
  badge: string;
  heading: string;
  intro: string;
  covers: string[];
  feature: Feature;
  cards: Card[];
  /** Grid span of the closing pass card, so the last row is full at every width. */
  passSpan: string;
};

const IB_LIBRARY: Library = {
  badge: "New: DP Maths courses with timed mock exams",
  heading: "IB DP Maths and MYP courses, with timed mock exams",
  intro:
    "Original questions written by the tutors who teach these courses, with mark schemes and worked solutions, and final answers marked the moment you finish. Pick one subject or a whole programme.",
  covers: ["MYP 4–5", "IB Diploma"],
  feature: {
    eyebrow: "MYP 4 and 5 · Grades 9 and 10",
    title: "Complete MYP courses",
    desc: "Maths (Extended or Standard), Biology, Chemistry and Physics, each a full course: a question bank, a five-rung ladder for every topic, 360° mastery and timed mocks in an exam room like the on-screen eAssessment.",
    href: "/resources/myp-complete-4-5/",
    stats: ["9,400+ questions", "16 papers a subject", "2 years' access"],
    stack: [
      { kind: "mock", code: "Maths" },
      { kind: "bank", code: "Biology" },
      { kind: "practice", code: "Chemistry" },
      { kind: "toolkit", code: "Physics" },
    ],
    links: [
      { label: "Extended Maths", href: "/resources/myp-extended-maths-4-5/" },
      { label: "Standard Maths", href: "/resources/myp-standard-maths-4-5/" },
      { label: "Biology", href: "/resources/myp-biology-4-5/" },
      { label: "Chemistry", href: "/resources/myp-chemistry-4-5/" },
      { label: "Physics", href: "/resources/myp-physics-4-5/" },
    ],
  },
  // Laptop: the course fills two rows on the left, four cards beside it, then two cards and the pass.
  cards: [
    {
      programme: "IB Diploma",
      title: "DP Maths AA HL",
      desc: "Every topic of Analysis and Approaches HL, a Paper 3 studio and timed mocks of Papers 1, 2 and 3.",
      href: "/resources/dp-maths-aa-hl/",
      cover: { kind: "mock", code: "AA · HL", label: "Course" },
      meta: ["Both years", "Paper 3 studio", "Mock exams"],
    },
    {
      programme: "IB Diploma",
      title: "DP Maths AA SL",
      desc: "Analysis and Approaches SL topic by topic, with timed Paper 1 and Paper 2 mocks marked as you finish.",
      href: "/resources/dp-maths-aa-sl/",
      cover: { kind: "bank", code: "AA · SL", label: "Course" },
      meta: ["Both years", "Mock exams"],
    },
    {
      programme: "IB Diploma",
      title: "DP Maths AI HL",
      desc: "Applications and Interpretation HL: modelling, statistics and technology, with Paper 3 investigations.",
      href: "/resources/dp-maths-ai-hl/",
      cover: { kind: "practice", code: "AI · HL", label: "Course" },
      meta: ["Both years", "Paper 3 studio", "Mock exams"],
    },
    {
      programme: "IB Diploma",
      title: "DP Maths AI SL",
      desc: "Applications and Interpretation SL topic by topic, with short-answer Paper 1 and long-answer Paper 2 mocks.",
      href: "/resources/dp-maths-ai-sl/",
      cover: { kind: "toolkit", code: "AI · SL", label: "Course" },
      meta: ["Both years", "Mock exams"],
    },
    {
      programme: "MYP 4 and 5",
      title: "MYP Sciences",
      desc: "Biology, Chemistry and Physics for both years, assessed against Criteria A to D like the eAssessment.",
      href: "/resources/myp-sciences-4-5/",
      cover: { kind: "bundle", code: "Sciences", label: "Bundle" },
      meta: ["3 subjects", "Criteria A–D"],
    },
    {
      programme: "MYP 4",
      title: "Complete MYP 4",
      desc: "Extended Maths and the three sciences for the first MYP year, with timed tests in an exam room.",
      href: "/resources/myp-complete-4/",
      cover: { kind: "planner", code: "MYP 4", label: "Bundle" },
      meta: ["4 subjects", "1 year"],
    },
  ],
  passSpan: "md:col-span-2 lg:col-span-1",
};

/** IGCSE-only pages get no shelf (no IGCSE course is on sale yet); pages naming IB (or both) get the IB one. "IB Gram" is the brand, not the programme. */
export function isIgcseOnly(topic: string): boolean {
  return /igcse/i.test(topic) && !/\bIB\b(?! ?Gram)/i.test(topic);
}

/* ── One deck: a swipe rail on phones, a bento from tablets up. ── */

const DECK =
  "no-accent-cycle -mx-4 mt-6 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pb-3 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden md:mx-0 md:mt-8 md:grid md:snap-none md:grid-cols-2 md:gap-4 md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-3";
const DECK_UNIFORM =
  "no-accent-cycle -mx-4 mt-6 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pb-3 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden md:mx-0 md:mt-8 md:grid md:snap-none md:grid-cols-2 md:gap-4 md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-3 [&>li]:!row-span-1 [&>li]:!col-span-1 [&>li]:!flex [&>li]:!flex-col";
/** Each card: most of a phone's width, so the next one peeks in and says "swipe". */
const ITEM = "group relative isolate flex w-[82%] max-w-[22rem] shrink-0 snap-start flex-col overflow-hidden md:w-auto md:max-w-none";
const LIFT =
  "transition-[translate,box-shadow] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:shadow-[0_28px_56px_-30px_rgba(15,35,80,0.6)] motion-safe:hover:-translate-y-1";
/** The whole card is the link; the title names it for screen readers. */
const OVERLAY =
  "after:absolute after:inset-0 after:z-[1] after:rounded-[1.25rem] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-4 focus-visible:after:outline-current";
/** The booklet's first sheet slides up when its card is hovered. */
const SHEET_LIFT = "motion-safe:[&_.rs-sheet]:transition-[translate] motion-safe:[&_.rs-sheet]:duration-300 group-hover:[&_.rs-sheet]:-translate-y-1.5";

function featureAsCard(f: Feature): Card {
  return {
    programme: f.eyebrow,
    title: f.title,
    desc: f.desc,
    href: f.href,
    cover: { kind: f.stack[0].kind, code: f.stack[0].code, label: f.title },
    meta: f.stats,
  };
}

function Stack({ covers }: { covers: Feature["stack"] }) {
  const n = covers.length;
  const width = 62;
  const step = (100 - width) / Math.max(1, n - 1);
  return (
    <div
      aria-hidden
      className="pointer-events-none relative mx-5 mt-auto h-40 [--step:1.6rem] sm:mx-7 sm:h-56 md:mt-7 md:h-auto md:min-h-60 lg:mt-2 lg:h-auto lg:min-h-64 lg:flex-1 lg:[--step:2.1rem]"
    >
      {covers.map((cover, i) => {
        const from = i - (n - 1) / 2;
        return (
          <div
            key={cover.code}
            className="absolute -bottom-5 rotate-(--tilt) motion-safe:transition-[translate,rotate] motion-safe:duration-500 motion-safe:ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:translate-x-(--dx) group-hover:translate-y-(--dy) group-hover:rotate-(--tilt-open)"
            style={
              {
                left: `${i * step}%`,
                width: `${width}%`,
                top: `calc(var(--step) * ${n - 1 - i})`,
                zIndex: n - i,
                "--tilt": `${from * 2}deg`,
                "--tilt-open": `${from * 3.5}deg`,
                "--dx": `${i * 7}%`,
                "--dy": `${i * -0.4}rem`,
              } as CSSProperties
            }
          >
            <Booklet
              kind={cover.kind}
              code={cover.code}
              kindLabel=""
              className="h-full rounded-t-[0.9rem] shadow-[0_-18px_36px_-16px_rgba(5,12,32,0.75)] ring-1 ring-white/10"
            />
          </div>
        );
      })}
    </div>
  );
}

function FeatureCard({ feature }: { feature: Feature }) {
  return (
    <li className={`${ITEM} rounded-[1.5rem] bg-primary bg-[radial-gradient(85%_55%_at_100%_0%,rgba(255,255,255,0.18),transparent_70%)] text-white md:col-span-2 md:grid md:grid-cols-2 lg:col-span-1 lg:row-span-2 lg:flex`}>
      <div className="p-5 sm:p-7">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-white/90">{feature.eyebrow}</p>
        <h3 className="mt-2 text-[1.65rem] font-extrabold leading-[1.05] tracking-[-0.03em] text-balance sm:text-[2.1rem]">
          <Link href={feature.href} prefetch={false} className={OVERLAY}>
            {feature.title}
          </Link>
        </h3>
        {/* Phones: the title, counts and courses say it; the full line would make every card in the deck as tall as this one. */}
        <p className="mt-3 hidden max-w-md text-[15px] leading-relaxed text-white/85 text-pretty md:block">{feature.desc}</p>
        <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="At a glance">
          {feature.stats.map((stat) => (
            <li key={stat} className="rounded-md bg-white/12 px-1.5 py-1 font-mono text-[10px] font-semibold text-white sm:px-2 sm:text-[11px]">
              {stat}
            </li>
          ))}
        </ul>
        {feature.links && (
          // Each pill sits above the card's own link (the gaps between them still open the card).
          <ul className="mt-5 flex flex-wrap gap-1.5" aria-label="Courses">
            {feature.links.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  prefetch={false}
                  className="relative z-[2] inline-flex h-8 items-center rounded-full bg-white px-3 text-[12px] font-bold text-foreground transition-colors hover:bg-secondary hover:text-secondary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Stack covers={feature.stack} />
    </li>
  );
}

function ShelfCard({ card }: { card: Card }) {
  return (
    <li className={`${ITEM} ${LIFT} rounded-[1.25rem] border border-border bg-card`}>
      <Booklet kind={card.cover.kind} code={card.cover.code} kindLabel={card.cover.label} className={`h-36 ${SHEET_LIFT}`} />
      <div className="flex flex-1 flex-col p-5">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{card.programme}</p>
        <h3 className="mt-1.5 text-[1.15rem] font-extrabold leading-snug tracking-[-0.02em] text-foreground text-balance">
          <Link href={card.href} prefetch={false} className={OVERLAY}>
            {card.title}
          </Link>
        </h3>
        <p className="mt-2 text-[14px] leading-relaxed text-muted-foreground text-pretty">{card.desc}</p>
        <div className="mt-auto flex items-end justify-between gap-3 pt-4">
          <ul className="flex flex-wrap gap-1.5">
            {card.meta.map((fact) => (
              <li key={fact} className="rounded-md bg-background px-2 py-1 font-mono text-[11px] font-semibold text-foreground/80">
                {fact}
              </li>
            ))}
          </ul>
          <ArrowRight aria-hidden className="mb-1 size-4 shrink-0 text-foreground transition-transform group-hover:translate-x-0.5" />
        </div>
      </div>
    </li>
  );
}

<<<<<<< Updated upstream
/** The Resources shelf, shown directly under the hero. Pass the page's H1 as `topic`. */
export function ResourcesGrid({ topic = "" }: { topic?: string }) {
  if (isIgcseOnly(topic)) return null;
  const { badge, heading, intro, covers, feature, cards, passSpan } = IB_LIBRARY;
=======
/** The Resources shelf, shown directly under the hero. Pass the page's H1 as `topic`.
 *  `uniform`: all cards the same height — no oversized feature card. Use on blog pages. */
export function ResourcesGrid({ topic = "", uniform = false }: { topic?: string; uniform?: boolean }) {
  const { badge, heading, intro, covers, feature, cards, passSpan } = isIgcseOnly(topic) ? IGCSE_LIBRARY : IB_LIBRARY;
>>>>>>> Stashed changes

  return (
    // data-nosnippet: the same copy sits on thousands of pages, so keep it out of their search snippets.
    <section className="relative overflow-hidden bg-background py-9 md:py-16" id="resources" aria-labelledby="resources-heading" data-nosnippet>
      <div className="mk-container">
        <p className="inline-flex items-center gap-2 rounded-full bg-secondary px-3.5 py-1.5 text-[12px] font-bold text-secondary-foreground">
          <span className="size-1.5 rounded-full bg-secondary-foreground" aria-hidden />
          {badge}
        </p>
        <h2 id="resources-heading" className="mt-4 text-[clamp(2rem,1.1rem+2.9vw,3.5rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-balance">
          {heading}
        </h2>
        <div className="mt-4 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between lg:gap-12">
          <p className="mk-intro max-w-3xl">{intro}</p>
          <ul className="hidden shrink-0 flex-wrap gap-2 text-[13px] font-semibold sm:flex" aria-label="Programmes covered">
            {covers.map((name) => (
              <li key={name} className="rounded-lg border border-primary/20 bg-card px-3 py-1.5 text-primary">
                {name}
              </li>
            ))}
          </ul>
        </div>

        <ul className={uniform ? DECK_UNIFORM : DECK}>
          {uniform ? (
            <>
              <ShelfCard card={featureAsCard(feature)} />
              {cards.map((card) => (
                <ShelfCard key={card.href} card={card} />
              ))}
            </>
          ) : (
            <>
              <FeatureCard feature={feature} />
              {cards.map((card) => (
                <ShelfCard key={card.href} card={card} />
              ))}
            </>
          )}
          <li className={`${ITEM} ${LIFT} rounded-[1.25rem] bg-secondary text-secondary-foreground ${uniform ? "" : passSpan}`}>
            <Booklet kind="pass" code="All access" kindLabel="12 months" className={`h-36 ${SHEET_LIFT}`} />
            <div className="flex flex-1 flex-col p-5">
              <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em]">Every programme</p>
              <h3 className="mt-1.5 text-[1.15rem] font-extrabold leading-snug tracking-[-0.02em] text-balance">
                <Link href="/resources/all-access-pass/" prefetch={false} className={OVERLAY}>
                  All-Access Pass
                </Link>
              </h3>
              <p className="mt-2 text-[14px] font-medium leading-relaxed">
                Every resource for 12 months with one payment, including each new one as it lands.
              </p>
              <span className="mt-auto inline-flex items-center gap-1.5 pt-4 text-[14px] font-bold">
                See the pass
                <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
          </li>
        </ul>

        <div className="mt-3 flex items-center justify-between gap-4 md:mt-6">
          <p aria-hidden className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted-foreground md:hidden">
            Swipe for all {cards.length + 2}
            <ArrowRight className="size-3.5" />
          </p>
          <Link
            href="/resources/"
            prefetch={false}
            className="group ml-auto inline-flex items-center gap-1.5 text-[14px] font-bold text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            See every resource
            <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
    </section>
  );
}

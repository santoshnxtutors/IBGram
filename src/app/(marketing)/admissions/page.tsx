import type { Metadata } from "next";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Globe2,
  Medal,
  MessageSquare,
  PenLine,
  Plus,
  ShieldCheck,
  Target,
  TrendingUp,
  UserRoundSearch,
} from "lucide-react";
import { AdmissionsConsultationForm } from "./consultation-form";
import { AdmissionsHeroVideo } from "./admissions-hero-video";
import { AdmissionsSubnav } from "./subnav";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { ADMISSIONS_OG_IMAGE, buildAdmissionsSchema } from "./schema";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

const AdmissionsPartnership = dynamic(() => import("./admissions-partnership").then((mod) => mod.AdmissionsPartnership));

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "Admissions Consulting for Global Universities | IB Gram" },
  description:
    "Get structured admissions planning for university shortlisting, essays, SOPs, interviews and applications across US, UK, Canada, Europe and more.",
  keywords: [
    "admissions consulting",
    "university admissions",
    "college counseling",
    "IB admissions support",
    "application strategy",
    "essay support",
  ],
  alternates: {
    canonical: "/admissions",
  },
  openGraph: {
    title: "Admissions Consulting for Global Universities | IB Gram",
    description:
      "Structured admissions planning for university shortlisting, essays, SOPs, interviews and global applications.",
    url: "/admissions",
    type: "website",
    siteName: "IB Gram",
    images: [{ url: ADMISSIONS_OG_IMAGE, alt: "Admissions consulting at IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Admissions Consulting for Global Universities | IB Gram",
    description:
      "Plan applications with clearer shortlisting, timelines, essays, interviews and final review support.",
    images: [ADMISSIONS_OG_IMAGE],
  },
});

const trustStats = [
  {
    value: "1:1",
    label: "Profile-led planning for each student",
  },
  {
    value: "Multi-country",
    label: "Shortlisting across different admissions systems",
  },
  {
    value: "Essays",
    label: "Planning, structure, review and refinement support",
  },
  {
    value: "Final review",
    label: "Checklist-led support before submission",
  },
];

const pillars = [
  {
    title: "University shortlisting",
    description:
      "Build a balanced list around academic fit, country preferences, programme requirements, cost and timeline.",
    icon: Target,
  },
  {
    title: "Application timeline",
    description:
      "Turn deadlines, documents, tests and recommendation steps into a clear weekly roadmap for the family.",
    icon: Medal,
  },
  {
    title: "Essays, SOPs and supplements",
    description:
      "Help students plan, structure, review and refine their own writing while keeping their voice intact.",
    icon: FileText,
  },
  {
    title: "Interview and final review",
    description:
      "Practice clear responses and check application forms, uploads and submission details before deadlines.",
    icon: MessageSquare,
  },
];

const processSteps = [
  {
    step: "01",
    title: "Assess",
    description:
      "Review academic record, goals, intended major, extracurricular depth, tests, deadlines and constraints.",
  },
  {
    step: "02",
    title: "Plan",
    description:
      "Build a realistic university list and application calendar across reach, target and likely-fit options.",
  },
  {
    step: "03",
    title: "Build",
    description:
      "Work on profile presentation, activity descriptions, essays, SOPs, recommendations and documentation.",
  },
  {
    step: "04",
    title: "Review",
    description:
      "Check forms, writing, uploads and deadline readiness so families can submit with fewer surprises.",
  },
];

const destinations = [
  {
    region: "United States",
    flags: ["us"],
    items: ["University list strategy", "Common App planning", "Supplement review", "Scholarship-aware timelines"],
  },
  {
    region: "United Kingdom",
    flags: ["gb"],
    items: ["UCAS planning", "Personal statement review", "Course fit checks", "Interview preparation where relevant"],
  },
  {
    region: "Europe and Asia",
    flags: ["eu", "sg", "hk"],
    items: ["Country-specific requirements", "English-taught programmes", "Documentation checklists", "Deadline tracking"],
  },
];

const differentiators = [
  "A structured roadmap that students and parents can follow without last-minute confusion.",
  "Shortlisting grounded in fit, requirements, timelines and the student profile.",
  "Essay and SOP guidance that supports student-owned writing instead of replacing it.",
  "Coordination between admissions planning, test prep and academic workload where needed.",
];

const faqs = [
  {
    question: "Who is this admissions support for?",
    answer:
      "Students and families who want a clearer application plan for undergraduate pathways across one or more countries.",
  },
  {
    question: "Can you help if we are applying to more than one country?",
    answer:
      "Yes. The plan can cover different admissions systems, deadlines, document requirements and test expectations.",
  },
  {
    question: "Do you write essays for students?",
    answer:
      "No. We help students plan, structure, review and refine their own work so the application stays authentic.",
  },
  {
    question: "Can this work alongside tutoring?",
    answer:
      "Yes. Admissions planning can be coordinated with IB, IGCSE or test prep support so timelines stay realistic.",
  },
  {
    question: "How early should we start?",
    answer:
      "Earlier is better, but the first consultation can still help families clarify priorities, deadlines and next steps.",
  },
  {
    question: "What should I prepare before the consultation?",
    answer:
      "Bring current grades, intended subjects, target countries, test plans, activity history and any urgent deadlines.",
  },
];

const collaborationPoints = [
  "Profile-led planning across academics, activities, essays, tests and deadlines.",
  "Country-specific guidance for families comparing different application systems.",
  "Parent-friendly communication that makes requirements, timelines and trade-offs easier to understand.",
  "Final review support focused on completeness, clarity and submission readiness.",
];

const outcomes = [
  { university: "US applications", flag: "US" },
  { university: "UK applications", flag: "UK" },
  { university: "Canada planning", flag: "CA" },
  { university: "Europe pathways", flag: "EU" },
  { university: "Singapore options", flag: "SG" },
  { university: "Australia options", flag: "AU" },
  { university: "Business programmes", flag: "BIZ" },
  { university: "STEM pathways", flag: "STEM" },
  { university: "Design portfolios", flag: "ART" },
  { university: "Medicine routes", flag: "MED" },
  { university: "Scholarship timelines", flag: "FIN" },
  { university: "Interview prep", flag: "INT" },
];

const planningCards = [
  { title: "Profile review", icon: UserRoundSearch, description: "Grades, subjects, activities, intended major and application readiness." },
  { title: "Country strategy", icon: Globe2, description: "Different requirements for US, UK, Canada, Europe, Singapore and beyond." },
  { title: "Writing support", icon: PenLine, description: "Personal statement, SOP and supplement review with student-owned voice." },
  { title: "Submission checks", icon: ClipboardCheck, description: "Document, deadline and form review before the family submits." },
];

const heroDestinations = [
  { code: "us", name: "USA" },
  { code: "gb", name: "UK" },
  { code: "ca", name: "Canada" },
  { code: "eu", name: "Europe" },
  { code: "sg", name: "Singapore" },
  { code: "au", name: "Australia" },
];

function SectionHeading({
  eyebrow,
  title,
  description,
  center = false,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  center?: boolean;
}) {
  return (
    <div className={`max-w-3xl ${center ? "mx-auto text-center" : ""}`}>
      <p className={`mk-eyebrow ${center ? "justify-center" : ""}`}>{eyebrow}</p>
      <h2 className="mk-title mt-4">{title}</h2>
      {description ? <p className="mk-intro mt-4">{description}</p> : null}
    </div>
  );
}

function Flag({ code, className = "size-5" }: { code: string; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/images/Countryflag/${code}.svg`}
      alt=""
      aria-hidden="true"
      width={20}
      height={20}
      loading="lazy"
      className={`${className} shrink-0 rounded-full border border-border object-cover`}
    />
  );
}

export default function AdmissionsPage() {
  return (
    <>
      <JsonLd
        data={buildAdmissionsSchema({
          path: "/admissions/",
          name: "Admissions Consulting for Global Universities",
          description: String(metadata.description),
          service: { name: "Admissions consulting", serviceType: "University admissions consulting" },
          faqs,
        })}
      />
      <style>{`
        body:has(main[data-page="admissions"]) footer {
          display: none !important;
        }

        body:has(main[data-page="admissions"]) main.flex-1 {
          flex: 0 0 auto !important;
        }

        body:has(main[data-page="admissions"]) {
          overflow-x: clip;
        }

        body:has(main[data-page="admissions"]) div.fixed:has(.ai-widget-ring) {
          display: none !important;
        }

        @media (max-width: 340px) {
          body:has(main[data-page="admissions"]) header .container {
            padding-left: 0.5rem;
            padding-right: 0.5rem;
          }
        }

        @keyframes adm-ticker {
          from { transform: translate3d(0, 0, 0); }
          to { transform: translate3d(-50%, 0, 0); }
        }
        .adm-ticker { animation: adm-ticker 40s linear infinite; }
        .adm-ticker-wrap:hover .adm-ticker { animation-play-state: paused; }
        @media (prefers-reduced-motion: reduce) {
          .adm-ticker { animation: none; }
        }
      `}</style>

      <main data-page="admissions" className="min-h-screen bg-background text-foreground">
        <AdmissionsSubnav active="consulting" />

        {/* HERO: credibility first */}
        <section className="relative overflow-hidden pb-14 pt-8 md:pb-20 md:pt-12">
          <div aria-hidden className="mk-hero-bg pointer-events-none absolute inset-0" />
          <div className="mk-container relative">
            <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
              <div className="lg:col-span-6">
                <p className="mk-eyebrow">Admissions consulting</p>
                <h1 className="mt-5 text-[2.5rem] font-extrabold leading-[1.03] tracking-[-0.035em] text-balance md:text-6xl xl:text-[4.25rem]">
                  Admissions planning <span className="text-primary">with more clarity.</span>
                </h1>
                <p className="mt-4 text-lg font-semibold text-foreground/80 md:text-xl">
                  A focused roadmap for students and parents.
                </p>
                <p className="mt-4 max-w-xl text-[1.0625rem] leading-[1.75] text-muted-foreground text-pretty md:text-lg">
                  From university shortlisting to essays, SOPs, interviews and final submission, IB Gram helps families build a practical application plan across global admissions systems.
                </p>

                <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                  <AdmissionsConsultationForm label="Book a consultation" service="Admissions Consulting" />
                  <Link
                    href="#admissions-mentors"
                    className="inline-flex h-14 w-full items-center justify-center rounded-xl border border-border bg-card px-7 text-base font-bold text-foreground shadow-[0_1px_2px_rgba(11,21,48,0.05)] transition-all hover:border-primary/40 hover:text-primary sm:w-auto"
                  >
                    Meet the admissions mentor
                  </Link>
                </div>

                <div className="mt-8 border-t border-border/70 pt-6">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">Applications planned for</p>
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {heroDestinations.map((d) => (
                      <li key={d.code} className="inline-flex items-center gap-2 rounded-full border border-border bg-card py-1 pl-1 pr-3 text-[13px] font-semibold text-foreground/80">
                        <Flag code={d.code} />
                        {d.name}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="lg:col-span-6">
                <AdmissionsHeroVideo />
                <dl className="no-accent-cycle mt-4 grid grid-cols-2 overflow-hidden rounded-[1.25rem] border border-border bg-card shadow-[0_1px_2px_rgba(11,21,48,0.04)]">
                  {trustStats.map((stat, i) => (
                    <div
                      key={stat.label}
                      className={`px-4 py-4 sm:px-5 sm:py-5 ${i % 2 === 1 ? "border-l border-border/70" : ""} ${i >= 2 ? "border-t border-border/70" : ""}`}
                    >
                      <dt className="text-lg font-bold leading-tight tracking-[-0.02em] text-primary sm:text-2xl">{stat.value}</dt>
                      <dd className="mt-1 text-[12px] leading-snug text-muted-foreground sm:text-[13px]">{stat.label}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          </div>
        </section>

        {/* PROOF STRIP */}
        <div className="adm-ticker-wrap overflow-hidden border-y border-border/70 bg-card py-4 [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
          <div className="adm-ticker flex w-max items-center gap-3">
            {[...outcomes, ...outcomes].map((o, i) => (
              <span
                key={i}
                aria-hidden={i >= outcomes.length ? true : undefined}
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-background py-1 pl-1 pr-3.5 text-[13px] font-semibold text-foreground/75"
              >
                <span className="rounded-full bg-accent px-2 py-0.5 font-mono text-[10px] font-bold text-primary">{o.flag}</span>
                {o.university}
              </span>
            ))}
          </div>
        </div>

        {/* APPLICATION PLANNING */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <SectionHeading
              eyebrow="Application planning"
              title="Clearer decisions before deadlines"
              description="Admissions support is most useful when every choice, document and deadline has a reason behind it."
            />
            <div className="no-accent-cycle mt-10 grid gap-px overflow-hidden rounded-[1.25rem] border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
              {planningCards.map((card) => (
                <div key={card.title} className="bg-card p-6 transition-colors hover:bg-accent/40">
                  <span className="mk-icon">
                    <card.icon className="size-[18px]" />
                  </span>
                  <h3 className="mt-4 text-lg font-bold tracking-[-0.01em]">{card.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{card.description}</p>
                </div>
              ))}
            </div>
            <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
              Outcomes vary by student profile, academic record, deadlines, university requirements and application quality.
            </p>
          </div>
        </section>

        {/* SERVICES */}
        <section className="bg-card py-16 md:py-24">
          <div className="mk-container">
            <SectionHeading
              eyebrow="Our services"
              title="Application support from planning to submission"
              description="Specific admissions help for families who want structure, honest trade-offs and careful execution."
            />
            <div className="no-accent-cycle mt-10 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
              {pillars.map((pillar, i) => (
                <article key={pillar.title} className="mk-card mk-card-hover group relative overflow-hidden bg-background p-6 md:p-7">
                  <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] origin-left scale-x-0 bg-gradient-to-r from-primary to-secondary transition-transform duration-300 group-hover:scale-x-100" />
                  <div className="flex items-center justify-between">
                    <span className="mk-icon">
                      <pillar.icon className="size-[18px]" />
                    </span>
                    <span className="font-mono text-xs text-muted-foreground/70">0{i + 1}</span>
                  </div>
                  <h3 className="mt-5 text-lg font-bold leading-snug tracking-[-0.01em]">{pillar.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{pillar.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* PROCESS */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <SectionHeading
              eyebrow="Our process"
              title="A clearer roadmap from profile to submission"
              description="A disciplined workflow helps families understand what matters now, what can wait and what needs careful review."
            />
            <ol className="no-accent-cycle relative mt-12 grid gap-8 lg:grid-cols-4 lg:gap-6">
              <span aria-hidden className="absolute left-5 top-5 hidden h-px bg-gradient-to-r from-primary/40 via-primary/20 to-transparent lg:block lg:left-5 lg:right-0" />
              <span aria-hidden className="absolute bottom-5 left-5 top-5 w-px bg-gradient-to-b from-primary/40 to-primary/5 lg:hidden" />
              {processSteps.map((step) => (
                <li key={step.step} className="relative flex gap-5 lg:block">
                  <span className="relative z-10 grid size-10 shrink-0 place-items-center rounded-full bg-primary font-mono text-xs font-bold text-primary-foreground shadow-[0_0_0_6px_var(--background)]">
                    {step.step}
                  </span>
                  <div className="lg:mt-5">
                    <h3 className="text-xl font-bold tracking-[-0.015em]">{step.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.description}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-12 flex items-start gap-3 rounded-[1.25rem] border border-primary/15 bg-accent p-5">
              <TrendingUp className="mt-0.5 size-5 shrink-0 text-primary" />
              <p className="text-sm leading-relaxed text-foreground/80">
                <strong className="font-semibold text-foreground">Realistic planning.</strong> The process adapts to each student&apos;s grades, goals, country mix, deadlines and writing readiness.
              </p>
            </div>
          </div>
        </section>

        {/* DESTINATIONS */}
        <section className="bg-card py-16 md:py-24">
          <div className="mk-container">
            <SectionHeading
              eyebrow="Global systems"
              title="Admissions support across major application routes"
              description="Country-specific planning helps families avoid treating every application system the same way."
            />
            <div className="no-accent-cycle mt-10 grid gap-5 lg:grid-cols-3">
              {destinations.map((destination) => (
                <article key={destination.region} className="mk-card mk-card-hover bg-background p-6 md:p-7">
                  <div className="flex items-center gap-3">
                    <span className="flex -space-x-1.5">
                      {destination.flags.map((code) => (
                        <Flag key={code} code={code} className="size-7 ring-2 ring-background" />
                      ))}
                    </span>
                    <h3 className="text-lg font-bold tracking-[-0.01em]">{destination.region}</h3>
                  </div>
                  <ul className="mt-5 divide-y divide-border/70 border-t border-border/70">
                    {destination.items.map((item) => (
                      <li key={item} className="flex items-center gap-3 py-3 text-sm text-foreground/80">
                        <CheckCircle2 className="size-4 shrink-0 text-primary" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* WHY US */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <div className="grid items-start gap-10 lg:grid-cols-12 lg:gap-12">
              <div className="lg:col-span-7">
                <SectionHeading eyebrow="Why IB Gram" title="Clearer planning, fewer last-minute surprises" />
                <ul className="mt-8 divide-y divide-border/70 rounded-[1.25rem] border border-border bg-card">
                  {differentiators.map((item) => (
                    <li key={item} className="flex items-start gap-4 px-5 py-5 text-[15px] leading-relaxed text-foreground/80">
                      <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <aside className="relative overflow-hidden rounded-[1.75rem] bg-primary p-7 text-primary-foreground shadow-[0_30px_60px_-30px_rgba(28,71,168,0.7)] md:p-8 lg:col-span-5 lg:mt-16">
                <div aria-hidden className="mk-playcard-navy pointer-events-none absolute inset-0" />
                <div className="relative">
                  <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-white/70">
                    <Award className="size-4 text-secondary" />
                    How the team helps
                  </p>
                  <ul className="mt-6 space-y-4">
                    {collaborationPoints.map((point) => (
                      <li key={point} className="flex items-start gap-3 text-[15px] leading-relaxed text-white/85">
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-secondary" />
                        {point}
                      </li>
                    ))}
                  </ul>
                  <blockquote className="mt-7 border-l-2 border-secondary pl-4 text-[15px] leading-relaxed text-white/80">
                    Admissions support should make the process clearer, not louder. The focus is on better decisions, stronger organisation and student-owned applications.
                  </blockquote>
                </div>
              </aside>
            </div>
          </div>
        </section>

        {/* MENTOR */}
        <div id="admissions-mentors" className="scroll-mt-24">
          <AdmissionsPartnership />
        </div>

        {/* FAQs */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <SectionHeading eyebrow="FAQs" title="Common questions, answered" />
            <div className="mt-10 grid gap-x-6 md:grid-cols-2">
              {[faqs.slice(0, Math.ceil(faqs.length / 2)), faqs.slice(Math.ceil(faqs.length / 2))].map((col, c) => (
                <div key={c} className="divide-y divide-border/70 border-y border-border/70 max-md:[&:last-child]:border-t-0">
                  {col.map((faq) => (
                    <details key={faq.question} className="group">
                      <summary className="flex cursor-pointer list-none items-start justify-between gap-4 py-5 text-base font-semibold text-foreground transition-colors hover:text-primary [&::-webkit-details-marker]:hidden">
                        {faq.question}
                        <Plus className="mt-0.5 size-5 shrink-0 text-primary transition-transform duration-200 group-open:rotate-45" />
                      </summary>
                      <p className="-mt-1 pb-5 pr-8 text-[15px] leading-relaxed text-muted-foreground">{faq.answer}</p>
                    </details>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="pb-24 pt-4">
          <div className="mk-container">
            <div className="relative overflow-hidden rounded-[2rem] bg-primary px-6 py-14 text-center text-primary-foreground shadow-[0_40px_80px_-40px_rgba(28,71,168,0.7)] md:px-14 md:py-20">
              <div aria-hidden className="mk-playcard-navy pointer-events-none absolute inset-0" />
              <div className="relative mx-auto max-w-3xl">
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/70">Admissions consultation</p>
                <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-balance md:text-5xl md:leading-[1.08]">
                  Ready to plan your applications with more clarity?
                </h2>
                <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-white/80 md:text-lg">
                  Start with a focused conversation about your student profile, country options, timelines and next steps.
                </p>
                <div className="mt-8 flex justify-center">
                  <AdmissionsConsultationForm label="Discuss my application plan" service="Admissions Consulting" variant="light" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="fixed bottom-4 right-4 z-[110] flex items-center gap-2 sm:bottom-5 sm:right-5">
          <AdmissionsConsultationForm label="Chat with us" service="Admissions Consulting" variant="floating" />
        </div>
      </main>
    </>
  );
}

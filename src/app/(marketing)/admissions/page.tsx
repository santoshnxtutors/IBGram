import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  FileText,
  Globe,
  GraduationCap,
  MapPin,
  Pen,
  Plus,
  Target,
  Users,
} from "lucide-react";
import { AdmissionsConsultationForm } from "./consultation-form";
import { AdmissionsSubnav } from "./subnav";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { ADMISSIONS_OG_IMAGE, buildAdmissionsSchema } from "./schema";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "Admissions Consulting & Test Prep | IB Gram" },
  description:
    "University admissions consulting for IB and IGCSE students. Application planning, profile building, test prep (SAT, GRE, GMAT, IELTS), and scholarship guidance across the US, UK, Europe, Canada, Singapore, and Australia.",
  keywords: [
    "admissions consulting", "university admissions", "college counseling",
    "IB admissions support", "application strategy", "essay support",
    "SAT prep", "IELTS prep", "GRE prep", "study abroad",
  ],
  alternates: { canonical: "/admissions" },
  openGraph: {
    title: "Admissions Consulting & Test Prep | IB Gram",
    description: "University admissions consulting for IB and IGCSE students across the US, UK, Europe, Canada, Singapore, and Australia.",
    url: "/admissions", type: "website", siteName: "IB Gram",
    images: [{ url: ADMISSIONS_OG_IMAGE, alt: "Admissions consulting at IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Admissions Consulting & Test Prep | IB Gram",
    description: "Application planning, profile building, and test prep for IB and IGCSE students worldwide.",
    images: [ADMISSIONS_OG_IMAGE],
  },
});

const faqs = [
  { question: "Who is this admissions support for?", answer: "IB and IGCSE students (and their families) applying to undergraduate programmes abroad. The support covers profile building, university selection, essays, recommendations, and test prep." },
  { question: "Can you help if we are applying to more than one country?", answer: "Yes. We build plans that cover multiple admissions systems, their different deadlines, document requirements, and test expectations side by side." },
  { question: "Do you write essays or SOPs for students?", answer: "No. We help students plan, structure, review, and refine their own work so the application stays authentic and in their voice." },
  { question: "Can admissions planning work alongside tutoring?", answer: "Yes. Admissions, test prep, and IB/IGCSE tutoring can be coordinated in one timeline so nothing clashes and nothing slips." },
  { question: "How early should we start?", answer: "Grade 10 or early Grade 11 is ideal for IB/IGCSE students — but even a late start benefits from a clear plan and prioritised steps." },
  { question: "What should I bring to the consultation?", answer: "Current grades, intended subjects, target countries, any test plans, activity history, and urgent deadlines. The more context, the better the plan." },
];

const destinations = [
  { code: "us", name: "United States", unis: "Ivy League, Stanford, MIT, UC system, Georgetown, NYU", tests: "SAT/ACT, TOEFL, AP", count: "12+" },
  { code: "gb", name: "United Kingdom", unis: "Oxford, Cambridge, Imperial, UCL, LSE, Edinburgh, KCL", tests: "IELTS, ESAT, UCAT", count: "10+" },
  { code: "ca", name: "Canada", unis: "UofT, McGill, UBC, Waterloo, McMaster, Queen's", tests: "IELTS/TOEFL", count: "8+" },
  { code: "eu", name: "Europe", unis: "TU Munich, ETH Zurich, Sciences Po, Bocconi, Delft", tests: "Varies by country", count: "10+" },
  { code: "sg", name: "Singapore", unis: "NUS, NTU, SMU, Yale-NUS, SUTD", tests: "SAT, IELTS", count: "5+" },
  { code: "au", name: "Australia", unis: "Melbourne, Sydney, ANU, UNSW, Monash, UQ", tests: "IELTS/PTE", count: "8+" },
] as const;

const services = [
  { title: "University admissions", desc: "Profile assessment, university shortlisting, timelines, essays, SOPs, interview prep, and final submission review.", icon: GraduationCap, detail: "Full-cycle support from first shortlist to final submit." },
  { title: "Test preparation", desc: "1-on-1 tutoring for SAT, ACT, AP, IELTS, TOEFL, GRE, GMAT, PTE, DET, and ESAT. Diagnostic mocks, weekly plans, timed practice.", icon: Target, detail: "Diagnostic → plan → drills → mock → test day." },
  { title: "Profile building", desc: "Activity descriptions, extracurricular positioning, achievement framing, and narrative building for stronger applications.", icon: Users, detail: "Make what you've done read the way it should." },
  { title: "Scholarship & financial aid", desc: "Scholarship-aware shortlisting, merit and need-based award identification, financial aid timelines, and application support.", icon: BookOpen, detail: "Find funding before the deadlines pass." },
] as const;

function Flag({ code }: { code: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`/images/Countryflag/${code}.svg`} alt="" aria-hidden="true" width={24} height={24} loading="lazy" className="size-6 shrink-0 rounded-full border border-border/30 object-cover" />
  );
}

export default function AdmissionsPage() {
  return (
    <>
      <JsonLd
        data={buildAdmissionsSchema({
          path: "/admissions/",
          name: "Admissions Consulting & Test Prep",
          description: String(metadata.description),
          service: { name: "Admissions consulting", serviceType: "University admissions consulting" },
          faqs,
        })}
      />
      <style>{`
        body:has(main[data-page="admissions"]) footer { display: none !important; }
        body:has(main[data-page="admissions"]) main.flex-1 { flex: 0 0 auto !important; }
        body:has(main[data-page="admissions"]) { overflow-x: clip; }
        body:has(main[data-page="admissions"]) div.fixed:has(.ai-widget-ring) { display: none !important; }
      `}</style>

      <main data-page="admissions" className="no-accent-cycle min-h-screen bg-background text-foreground">
        <AdmissionsSubnav active="consulting" />

        {/* ═══ HERO ═══ */}
        <section className="relative overflow-hidden bg-primary">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_50%_at_50%_-20%,rgba(255,255,255,0.12),transparent)]" />
          <div className="relative mx-auto max-w-7xl px-5 pb-14 pt-10 sm:px-8 md:pb-20 md:pt-14 lg:pb-24 lg:pt-16">
            <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
              <div className="lg:col-span-7">
                <div className="inline-flex items-center gap-2 rounded-full border border-primary-foreground/15 bg-primary-foreground/8 px-3.5 py-1.5">
                  <span className="size-1.5 rounded-full bg-primary-foreground/60" />
                  <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-primary-foreground/70">Admissions consulting</span>
                </div>
                <h1 className="mt-5 text-[clamp(2rem,1rem+4vw,3.75rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-primary-foreground">
                  Your university application, planned from start to finish.
                </h1>
                <p className="mt-5 max-w-lg text-[15px] leading-[1.7] text-primary-foreground/65 sm:text-base">
                  Profile assessment, university shortlisting, essay review, interview prep, and test prep for IB and IGCSE students applying to universities in 6+ countries. One plan. Every deadline covered.
                </p>
                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <AdmissionsConsultationForm label="Book a free consultation" service="Admissions Consulting" variant="light" />
                  <Link href="/admissions/test-prep/" className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary-foreground/15 bg-primary-foreground/8 px-6 text-sm font-bold text-primary-foreground transition-all hover:bg-primary-foreground/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-foreground/40 sm:h-14 sm:px-7 sm:text-[15px]">
                    Test prep <ArrowRight className="size-4" />
                  </Link>
                </div>
              </div>

              {/* Stats */}
              <div className="lg:col-span-5">
                <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-primary-foreground/10 bg-primary-foreground/5 backdrop-blur">
                  {([
                    { n: "30+", l: "Students placed", sub: "across 6 countries" },
                    { n: "95%", l: "Success rate", sub: "first-choice university" },
                    { n: "50+", l: "Universities", sub: "students admitted to" },
                    { n: "10", l: "Tests covered", sub: "SAT to ESAT" },
                  ] as const).map((s, i) => (
                    <div key={s.l} className={`px-5 py-6 sm:px-6 sm:py-7 ${i % 2 === 1 ? "border-l border-primary-foreground/8" : ""} ${i >= 2 ? "border-t border-primary-foreground/8" : ""}`}>
                      <p className="text-2xl font-extrabold tabular-nums text-primary-foreground sm:text-3xl">{s.n}</p>
                      <p className="mt-1 text-[12px] font-bold text-primary-foreground/70">{s.l}</p>
                      <p className="text-[11px] text-primary-foreground/40">{s.sub}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* University trust strip */}
            <div className="mt-10 border-t border-primary-foreground/8 pt-5 lg:mt-14">
              <p className="mb-3 text-[10px] font-bold uppercase tracking-[0.2em] text-primary-foreground/30">Where our students have been admitted</p>
              <div className="flex items-center gap-6 overflow-x-auto scrollbar-hide sm:gap-8 md:justify-start">
                {["Oxford", "Cambridge", "Stanford", "Cornell", "NUS", "NTU", "Columbia", "UPenn", "Imperial", "UCL", "McGill", "UofT"].map((u) => (
                  <span key={u} className="shrink-0 text-[12px] font-bold text-primary-foreground/35 sm:text-[13px]">{u}</span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ═══ WHAT WE DO ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">What we do</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">
                Four services. One integrated plan.
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
                Most students need more than one of these. We coordinate them in a single timeline so nothing clashes and nothing slips.
              </p>
            </div>
            <div className="mt-10 grid gap-4 sm:grid-cols-2">
              {services.map((s) => {
                const Icon = s.icon;
                return (
                  <article key={s.title} className="group relative overflow-hidden rounded-2xl border border-border/50 bg-card p-6 transition-all hover:border-primary/25 hover:shadow-[0_8px_30px_-12px_rgba(28,71,168,0.12)] sm:p-7">
                    <div className="flex items-start gap-4">
                      <div className="grid size-11 shrink-0 place-items-center rounded-xl border border-primary/12 bg-primary/5">
                        <Icon className="size-5 text-primary" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-bold tracking-tight">{s.title}</h3>
                        <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{s.desc}</p>
                        <p className="mt-3 flex items-center gap-1.5 text-[12px] font-bold text-primary">
                          <ArrowRight className="size-3" />{s.detail}
                        </p>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* ═══ HOW IT WORKS ═══ */}
        <section className="border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="text-center">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">How it works</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">From first conversation to final submission</h2>
            </div>
            <div className="relative mt-12">
              <div aria-hidden className="absolute left-5 top-0 hidden h-full w-px bg-gradient-to-b from-primary/30 via-primary/15 to-transparent sm:block" />
              <div className="space-y-8 sm:space-y-10">
                {([
                  { n: "01", t: "Assess", d: "We review your academic record, predicted grades, extracurriculars, test scores, target countries, and timelines. The goal: a clear picture of where you stand and what needs to happen." },
                  { n: "02", t: "Plan", d: "We build a realistic university list — reach, target, and likely-fit — with a calendar that maps every deadline, document, test date, and essay draft across all your applications." },
                  { n: "03", t: "Build", d: "Profile presentation, activity descriptions, essays, SOPs, recommendations, interview preparation. Each piece reviewed and refined until it represents you accurately." },
                  { n: "04", t: "Submit & track", d: "Final checks on every form, upload, and deadline. Post-submission, we help with waitlist strategies, offer comparisons, scholarship follow-ups, and deposit decisions." },
                ] as const).map((step) => (
                  <div key={step.n} className="flex gap-5 sm:gap-8">
                    <div className="relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-primary bg-background font-mono text-xs font-extrabold text-primary shadow-[0_0_0_4px_var(--card)]">
                      {step.n}
                    </div>
                    <div className="max-w-2xl pb-2">
                      <h3 className="text-lg font-bold tracking-tight">{step.t}</h3>
                      <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">{step.d}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ═══ DESTINATIONS ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Destinations</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">
                Where our students go
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
                Each country has its own admissions system, deadlines, documents, and tests. We plan across all of them.
              </p>
            </div>
            <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {destinations.map((d) => (
                <article key={d.code} className="group rounded-2xl border border-border/50 bg-card p-5 transition-all hover:border-primary/20 hover:shadow-[0_6px_24px_-10px_rgba(28,71,168,0.1)]">
                  <div className="flex items-center gap-3">
                    <Flag code={d.code} />
                    <div>
                      <h3 className="text-[15px] font-bold">{d.name}</h3>
                      <p className="flex items-center gap-1 text-[12px] font-semibold text-primary"><MapPin className="size-3" />{d.count} universities</p>
                    </div>
                  </div>
                  <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">{d.unis}</p>
                  <div className="mt-3 flex items-center gap-1.5 border-t border-border/40 pt-3">
                    <FileText className="size-3 text-muted-foreground/50" />
                    <span className="text-[11px] font-semibold text-muted-foreground/60">Tests: {d.tests}</span>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ WHY IB GRAM ═══ */}
        <section className="border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="grid gap-10 lg:grid-cols-12 lg:gap-14">
              <div className="lg:col-span-7">
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Why IB Gram</p>
                <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">
                  What makes this different
                </h2>
                <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted-foreground">
                  Most admissions consultants work in isolation from academics and test prep. We don&apos;t. Everything is planned together.
                </p>
                <div className="mt-8 space-y-3">
                  {([
                    { t: "One integrated timeline", d: "Admissions deadlines, test dates, IB/IGCSE commitments, and essay drafts in a single plan. No clashes, no missed deadlines." },
                    { t: "Student-owned writing", d: "We guide structure, review drafts, and push clarity — but every word stays yours. Admissions offices detect ghostwritten work." },
                    { t: "Fit-based shortlisting", d: "University lists are grounded in your academic profile, test scores, and what each programme actually requires — not reputation alone." },
                    { t: "Multi-country planning", d: "Different systems, different calendars, different documents. We plan across UK, US, Canada, Europe, Singapore, and Australia in parallel." },
                    { t: "Coordination with tutoring", d: "If you're also doing IB/IGCSE tutoring or test prep with us, your admissions consultant sees the same calendar and adjusts the plan." },
                  ] as const).map((item) => (
                    <div key={item.t} className="flex items-start gap-3 rounded-xl border border-border/40 bg-background p-4 transition-colors hover:border-primary/15">
                      <CheckCircle2 className="mt-0.5 size-[18px] shrink-0 text-primary" />
                      <div>
                        <h3 className="text-[14px] font-bold">{item.t}</h3>
                        <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{item.d}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <aside className="lg:col-span-5">
                <div className="overflow-hidden rounded-2xl border border-primary/10 bg-primary/[0.03]">
                  <div className="border-b border-primary/8 px-5 py-3.5">
                    <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-primary">
                      <Pen className="size-3.5" /> How the team helps
                    </p>
                  </div>
                  <ul className="space-y-3.5 p-5">
                    {[
                      "Assess your profile across academics, activities, tests, and deadlines before making recommendations.",
                      "Build a university shortlist based on fit, requirements, and what your profile can support.",
                      "Guide essay planning and review — structure, clarity, voice — without replacing your writing.",
                      "Coordinate test prep and tutoring timelines so your workload stays realistic.",
                      "Run final submission checks for completeness, accuracy, and deadline readiness.",
                      "Support waitlist strategy, offer comparisons, and scholarship follow-ups after submission.",
                    ].map((p) => (
                      <li key={p} className="flex items-start gap-2.5 text-[13px] leading-relaxed text-foreground/75">
                        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        {p}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-4 rounded-2xl border border-border/50 bg-background p-5">
                  <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">Typical student journey</p>
                  <div className="mt-3 space-y-2.5">
                    {["Grade 10–11: Profile assessment + test plan", "6–9 months before deadline: University list + essay planning", "3–6 months before: Essay drafts + recommendation strategy", "Final month: Submission review + deadline tracking", "Post-submission: Waitlist strategy + offer decisions"].map((step) => (
                      <div key={step} className="flex items-start gap-2 text-[13px] leading-snug text-foreground/70">
                        <span className="mt-1 size-1.5 shrink-0 rounded-full bg-primary/40" />
                        {step}
                      </div>
                    ))}
                  </div>
                </div>
              </aside>
            </div>
          </div>
        </section>

        {/* ═══ RESULTS BAR ═══ */}
        <section className="bg-primary">
          <div className="mx-auto grid max-w-5xl grid-cols-2 gap-y-6 px-5 py-10 sm:grid-cols-4 sm:gap-3 sm:px-8 md:py-14">
            {([
              { n: "30+", l: "Students admitted" },
              { n: "95%", l: "Target university rate" },
              { n: "6", l: "Countries covered" },
              { n: "100%", l: "Personalised plans" },
            ] as const).map((s) => (
              <div key={s.l} className="text-center text-primary-foreground">
                <p className="text-3xl font-extrabold tabular-nums sm:text-4xl">{s.n}</p>
                <p className="mt-1 text-[11px] font-bold uppercase tracking-[0.14em] text-primary-foreground/50">{s.l}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ═══ SUCCESS STORIES ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Success stories</p>
                <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">Where our students got in</h2>
              </div>
              <Link href="/admissions/success-stories/" className="hidden cursor-pointer items-center gap-1.5 text-sm font-bold text-primary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:inline-flex">
                See all stories <ArrowRight className="size-4" />
              </Link>
            </div>
            <div className="mt-8 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <Link key={n} href="/admissions/success-stories/" className="group cursor-pointer overflow-hidden rounded-xl border border-border/40 bg-card shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/20 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                  <div className="relative aspect-[4/5]">
                    <Image src={`/Admission/success-stories/${n}.png`} alt={`Student success story ${n}`} fill sizes="(min-width: 1024px) 14vw, (min-width: 640px) 22vw, 30vw" className="object-contain p-1.5" />
                  </div>
                </Link>
              ))}
            </div>
            <Link href="/admissions/success-stories/" className="mt-5 inline-flex cursor-pointer items-center gap-1.5 text-sm font-bold text-primary hover:text-foreground sm:hidden">
              See all stories <ArrowRight className="size-4" />
            </Link>
          </div>
        </section>

        {/* ═══ PARTNERSHIP ═══ */}
        <section id="admissions-mentors" className="scroll-mt-20 border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Partnership</p>
            <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">Ethos Education x IB Gram</h2>
            <div className="mt-8 grid overflow-hidden rounded-2xl border border-border/50 bg-background shadow-sm sm:grid-cols-[240px_1fr] lg:grid-cols-[300px_1fr]">
              <div className="h-[220px] overflow-hidden bg-muted sm:h-auto">
                <Image src="/Admission/ethiosprofile.png" alt="Saurabh Taluja — Ethos Education" width={1122} height={1402} sizes="(min-width: 1024px) 300px, (min-width: 640px) 240px, 100vw" className="h-full w-full object-cover object-[50%_22%]" />
              </div>
              <div className="p-6 sm:p-8">
                <h3 className="text-xl font-extrabold tracking-tight sm:text-2xl">1:1 Ivy Mentor Session</h3>
                <p className="mt-1 text-sm font-semibold text-primary">with Saurabh Taluja</p>
                <p className="mt-3 text-[14px] leading-relaxed text-muted-foreground">
                  Cornell experience, 10+ years mentoring, 50+ schools, admits to NUS, NTU, Stanford, UPenn, Columbia, and more. A focused session to assess your profile, discuss university fit, and lay out the first steps.
                </p>
                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  {["Personalised profile assessment", "University fit discussion", "Scholarship planning", "Application-readiness review"].map((item) => (
                    <span key={item} className="flex items-center gap-2 text-[13px] text-foreground/70">
                      <CheckCircle2 className="size-3.5 shrink-0 text-primary" />{item}
                    </span>
                  ))}
                </div>
                <div className="mt-6">
                  <AdmissionsConsultationForm label="Book a session" service="Admissions Consulting" variant="solid" />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ═══ FAQ ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8 md:py-24">
            <div className="text-center">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">FAQ</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.25rem)] font-extrabold tracking-[-0.03em]">Frequently asked questions</h2>
            </div>
            <div className="mt-10 divide-y divide-border/60 rounded-2xl border border-border/50 bg-card">
              {faqs.map((faq) => (
                <details key={faq.question} className="group">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4 text-[14px] font-semibold text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 [&::-webkit-details-marker]:hidden sm:text-[15px]">
                    {faq.question}
                    <Plus className="mt-0.5 size-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-45" />
                  </summary>
                  <p className="-mt-1 px-5 pb-4 pr-10 text-[13px] leading-relaxed text-muted-foreground sm:text-sm">{faq.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ FINAL CTA ═══ */}
        <section className="bg-primary py-16 text-center text-primary-foreground md:py-24">
          <div className="mx-auto max-w-2xl px-5 sm:px-8">
            <Globe className="mx-auto size-8 text-primary-foreground/30" />
            <h2 className="mt-4 text-[clamp(1.5rem,1rem+2.4vw,2.75rem)] font-extrabold leading-[1.08] tracking-[-0.03em]">
              Start planning your application
            </h2>
            <p className="mx-auto mt-4 max-w-md text-[15px] leading-relaxed text-primary-foreground/60">
              A free 15-minute consultation. No commitments. We review your profile, discuss your goals, and suggest a realistic plan.
            </p>
            <div className="mt-7 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
              <AdmissionsConsultationForm label="Book a free consultation" service="Admissions Consulting" variant="light" />
              <Link href="/admissions/test-prep/" className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary-foreground/15 bg-primary-foreground/8 px-6 text-sm font-bold text-primary-foreground transition-all hover:bg-primary-foreground/15 sm:h-14 sm:px-7 sm:text-[15px]">
                Test prep <ArrowRight className="size-4" />
              </Link>
            </div>
          </div>
        </section>

        {/* Page footer */}
        <footer className="border-t border-border/40 py-6">
          <p className="text-center text-[11px] text-muted-foreground/50">
            Outcomes vary by student profile, academic record, deadlines, university requirements, and application quality.
          </p>
        </footer>

        {/* Floating WhatsApp */}
        <div className="fixed bottom-4 right-4 z-[110] sm:bottom-5 sm:right-5">
          <AdmissionsConsultationForm label="Chat with us" service="Admissions Consulting" variant="floating" />
        </div>
      </main>
    </>
  );
}

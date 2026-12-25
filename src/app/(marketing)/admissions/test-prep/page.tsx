"use client";

import Link from "next/link";
import { AdmissionsSubnav } from "../subnav";
import { ArrowRight, BookOpen, CheckCircle2, Clock, Plus, Star, Target, TrendingUp } from "lucide-react";
import { AdmissionsConsultationForm } from "../consultation-form";

const TESTS = [
  { name: "SAT", desc: "US undergraduate admissions. Maths and evidence-based reading and writing.", region: "US" },
  { name: "ACT", desc: "US undergraduate admissions. English, maths, reading, science, optional writing.", region: "US" },
  { name: "AP", desc: "Advanced Placement exams. College-level credit while still in school.", region: "US" },
  { name: "IELTS", desc: "English proficiency for UK, Australian, Canadian, and European universities.", region: "UK" },
  { name: "TOEFL iBT", desc: "English proficiency accepted by US, Canadian, and global universities.", region: "US" },
  { name: "GRE", desc: "Graduate school admissions. Verbal, quantitative, and analytical writing.", region: "Global" },
  { name: "GMAT", desc: "Business school admissions. Focus edition: data insights, verbal, quant.", region: "Global" },
  { name: "PTE", desc: "Pearson English proficiency. Computer-scored, fast results.", region: "Global" },
  { name: "DET", desc: "Duolingo English Test. Online, adaptive, accepted by 5,000+ programmes.", region: "Global" },
  { name: "ESAT", desc: "Engineering and Science Admissions Test for UK universities.", region: "UK" },
];

const FEATURES = [
  { title: "Test-specific tutors", desc: "Tutors who teach one test well: its question types, timing, scoring, and the mistakes that cost the most marks.", icon: BookOpen },
  { title: "One-to-one sessions", desc: "Each session works on the sections where you are losing marks — not a fixed syllabus repeated for every student.", icon: Target },
  { title: "Drills and full mocks", desc: "Section drills during the week. Full timed mocks before the test. Speed, accuracy, and stamina built together.", icon: Clock },
  { title: "Score tracking", desc: "Every mock is logged against your target. You can see which sections are moving and which need more time.", icon: TrendingUp },
];

const PROCESS = [
  { step: "01", title: "Diagnose", desc: "A full diagnostic mock under real conditions. We score it, section by section, and identify where marks are being lost and why." },
  { step: "02", title: "Plan", desc: "A weekly plan built around your test date and target score. It tells you what to work on each week and what to leave alone." },
  { step: "03", title: "Practice", desc: "One-to-one sessions on the sections that need work. Section drills between sessions. Strategy for each question type." },
  { step: "04", title: "Perform", desc: "Final full-length timed mocks under exam conditions. Test-day strategy: timing, order, flagging, and energy management." },
];

const RESULTS = [
  { name: "Ketan Kanish", test: "SAT", score: "1560", improvement: "+180 points" },
  { name: "Tania Sharma", test: "IELTS", score: "8.5", improvement: "+1.5 bands" },
  { name: "Vivan Jindal", test: "GRE", score: "335", improvement: "+22 points" },
  { name: "Saanvi Sharma", test: "TOEFL", score: "118", improvement: "+14 points" },
];

const TESTIMONIALS = [
  { quote: "My SAT score went from 1380 to 1540 in 8 weeks. The structured approach and targeted drills made all the difference.", name: "Sarah Yadav", test: "SAT 1540", location: "Delhi" },
  { quote: "IB Gram's IELTS tutor knew exactly where I was losing marks. Went from 7.0 to 8.5 before my UK application deadline.", name: "Bhavya Puri", test: "IELTS 8.5", location: "Gurugram" },
  { quote: "The GRE prep was methodical and data-driven. I could see my progress week by week. Scored 335 and got into my dream programme.", name: "Akshat Raut", test: "GRE 335", location: "Mumbai" },
];

const STATS = [
  { value: "500+", label: "Students trained" },
  { value: "95%", label: "Hit target score" },
  { value: "+150", label: "Avg SAT improvement" },
  { value: "10", label: "Tests covered" },
];

export default function TestPrepPage() {
  return (
    <>
      <style>{`
        body:has(main[data-page="test-prep"]) footer { display: none !important; }
        body:has(main[data-page="test-prep"]) main.flex-1 { flex: 0 0 auto !important; }
        body:has(main[data-page="test-prep"]) { overflow-x: clip; }
        body:has(main[data-page="test-prep"]) div.fixed:has(.ai-widget-ring) { display: none !important; }
      `}</style>

      <main data-page="test-prep" className="no-accent-cycle min-h-screen bg-background text-foreground">
        <AdmissionsSubnav active="test-prep" />

        {/* ═══ HERO ═══ */}
        <section className="relative overflow-hidden bg-primary">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_50%_at_50%_-20%,rgba(255,255,255,0.12),transparent)]" />
          <div className="relative mx-auto max-w-7xl px-5 pb-14 pt-10 sm:px-8 md:pb-20 md:pt-14 lg:pb-24 lg:pt-16">
            <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
              <div className="lg:col-span-7">
                <div className="inline-flex items-center gap-2 rounded-full border border-primary-foreground/15 bg-primary-foreground/8 px-3.5 py-1.5">
                  <span className="size-1.5 rounded-full bg-primary-foreground/60" />
                  <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-primary-foreground/70">Test preparation</span>
                </div>
                <h1 className="mt-5 text-[clamp(2rem,1rem+4vw,3.75rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-primary-foreground">
                  One-to-one test prep for SAT, IELTS, GRE, and more.
                </h1>
                <p className="mt-5 max-w-lg text-[15px] leading-[1.7] text-primary-foreground/65 sm:text-base">
                  Every student starts with a diagnostic mock, gets a weekly plan built around their test date and target score, and practises under timed conditions until ready.
                </p>
                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <AdmissionsConsultationForm label="Book a consultation" service="Test Prep" variant="light" />
                  <a href="#tests" className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary-foreground/15 bg-primary-foreground/8 px-6 text-sm font-bold text-primary-foreground transition-all hover:bg-primary-foreground/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-foreground/40 sm:h-14 sm:px-7 sm:text-[15px]">
                    See the tests we cover <ArrowRight className="size-4" />
                  </a>
                </div>
              </div>

              {/* Stats */}
              <div className="lg:col-span-5">
                <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-primary-foreground/10 bg-primary-foreground/5 backdrop-blur">
                  {STATS.map((stat, i) => (
                    <div key={stat.label} className={`px-5 py-6 sm:px-6 sm:py-7 ${i % 2 === 1 ? "border-l border-primary-foreground/8" : ""} ${i >= 2 ? "border-t border-primary-foreground/8" : ""}`}>
                      <p className="text-2xl font-extrabold tabular-nums text-primary-foreground sm:text-3xl">{stat.value}</p>
                      <p className="mt-1 text-[12px] font-bold text-primary-foreground/70">{stat.label}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ═══ TESTS GRID ═══ */}
        <section id="tests" className="scroll-mt-20 border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Tests we cover</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">
                Ten tests, each with its own specialist tutors
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
                Admission tests, English proficiency tests, and subject exams for universities in the US, UK, and beyond.
              </p>
            </div>
            <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {TESTS.map((test) => (
                <div key={test.name} className="rounded-xl border border-border/50 bg-card p-4 transition-all hover:border-primary/20 hover:shadow-[0_4px_16px_-8px_rgba(28,71,168,0.1)] sm:p-5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-base font-bold tracking-tight sm:text-lg">{test.name}</span>
                    <span className="rounded-md border border-primary/15 bg-primary/5 px-1.5 py-0.5 font-mono text-[10px] font-bold text-primary">{test.region}</span>
                  </div>
                  <p className="mt-2 text-[12px] leading-snug text-muted-foreground sm:text-[13px]">{test.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ RESULTS ═══ */}
        <section className="border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Results</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">Recent score improvements</h2>
            </div>
            <div className="mt-10 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
              {RESULTS.map((r) => (
                <div key={r.name} className="rounded-2xl border border-border/50 bg-background p-5 md:p-6">
                  <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">{r.test}</p>
                  <p className="mt-2 text-3xl font-extrabold tabular-nums tracking-[-0.03em] md:text-4xl">{r.score}</p>
                  <span className="mt-3 inline-flex rounded-full border border-primary/15 bg-primary/5 px-2.5 py-1 text-xs font-bold text-primary">{r.improvement}</span>
                  <p className="mt-4 border-t border-border/40 pt-3 text-sm font-semibold text-foreground/80">{r.name}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ HOW IT WORKS ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">How it works</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">
                How test prep works at IB Gram
              </h2>
            </div>

            {/* Features */}
            <div className="mt-10 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {FEATURES.map((f) => {
                const Icon = f.icon;
                return (
                  <article key={f.title} className="rounded-2xl border border-border/50 bg-card p-6 transition-all hover:border-primary/20 hover:shadow-[0_6px_24px_-10px_rgba(28,71,168,0.1)]">
                    <div className="grid size-10 place-items-center rounded-xl border border-primary/12 bg-primary/5">
                      <Icon className="size-[18px] text-primary" />
                    </div>
                    <h3 className="mt-4 text-base font-bold tracking-tight">{f.title}</h3>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{f.desc}</p>
                  </article>
                );
              })}
            </div>

            {/* Process timeline */}
            <div className="relative mt-16">
              <div aria-hidden className="absolute left-5 top-0 hidden h-full w-px bg-gradient-to-b from-primary/30 via-primary/15 to-transparent sm:block" />
              <div className="space-y-8 sm:space-y-10">
                {PROCESS.map((step) => (
                  <div key={step.step} className="flex gap-5 sm:gap-8">
                    <div className="relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-primary bg-background font-mono text-xs font-extrabold text-primary shadow-[0_0_0_4px_var(--background)]">
                      {step.step}
                    </div>
                    <div className="max-w-2xl pb-2">
                      <h3 className="text-lg font-bold tracking-tight">{step.title}</h3>
                      <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">{step.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ═══ TESTIMONIALS ═══ */}
        <section className="border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 md:py-24">
            <div className="max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Students</p>
              <h2 className="mt-3 text-[clamp(1.5rem,1rem+2vw,2.5rem)] font-extrabold tracking-[-0.03em]">What students say</h2>
            </div>
            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {TESTIMONIALS.map((t) => (
                <figure key={t.name} className="flex flex-col rounded-2xl border border-border/50 bg-background p-6 md:p-7">
                  <div className="flex gap-0.5 text-primary" role="img" aria-label="5 out of 5">
                    {[...Array(5)].map((_, i) => <Star key={i} className="size-4 fill-current" aria-hidden />)}
                  </div>
                  <blockquote className="mt-4 text-[14px] leading-relaxed text-foreground/80">&ldquo;{t.quote}&rdquo;</blockquote>
                  <figcaption className="mt-auto flex items-center justify-between gap-3 border-t border-border/40 pt-5">
                    <span>
                      <span className="block text-sm font-bold">{t.name}</span>
                      <span className="block text-xs text-muted-foreground">{t.location}</span>
                    </span>
                    <span className="rounded-full border border-primary/15 bg-primary/5 px-3 py-1 text-xs font-bold text-primary">{t.test}</span>
                  </figcaption>
                </figure>
              ))}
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
              {[
                { q: "How long does test prep usually take?", a: "It depends on the test and your starting score. SAT prep is typically 6–10 weeks; IELTS can be 4–8 weeks. We set the timeline after the diagnostic." },
                { q: "Can I combine test prep with admissions consulting?", a: "Yes. The test prep calendar is built to fit alongside your application timeline so nothing clashes." },
                { q: "Do you do group classes?", a: "No. All sessions are one-to-one. The tutor works only on the sections where you are losing marks." },
                { q: "What if I need to retake?", a: "We review your first attempt score report, adjust the plan to focus on the sections that underperformed, and prepare you for the next sitting." },
                { q: "How are mocks conducted?", a: "Full-length, timed, under exam conditions. Scored and reviewed section by section with your tutor." },
              ].map((faq) => (
                <details key={faq.q} className="group">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4 text-[14px] font-semibold text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 [&::-webkit-details-marker]:hidden sm:text-[15px]">
                    {faq.q}
                    <Plus className="mt-0.5 size-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-45" />
                  </summary>
                  <p className="-mt-1 px-5 pb-4 pr-10 text-[13px] leading-relaxed text-muted-foreground sm:text-sm">{faq.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ CTA ═══ */}
        <section className="bg-primary py-16 text-center text-primary-foreground md:py-24">
          <div className="mx-auto max-w-2xl px-5 sm:px-8">
            <h2 className="text-[clamp(1.5rem,1rem+2.4vw,2.75rem)] font-extrabold leading-[1.08] tracking-[-0.03em]">
              Ready to plan your test prep?
            </h2>
            <p className="mx-auto mt-4 max-w-md text-[15px] leading-relaxed text-primary-foreground/60">
              Start with a short consultation. We look at your test date, target score, and current level, then suggest a weekly plan.
            </p>
            <div className="mt-7 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
              <AdmissionsConsultationForm label="Book a consultation" service="Test Prep" variant="light" />
              <Link href="/admissions/" className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary-foreground/15 bg-primary-foreground/8 px-6 text-sm font-bold text-primary-foreground transition-all hover:bg-primary-foreground/15 sm:h-14 sm:px-7 sm:text-[15px]">
                Admissions consulting <ArrowRight className="size-4" />
              </Link>
            </div>
          </div>
        </section>

        <footer className="border-t border-border/40 py-6">
          <p className="text-center text-[11px] text-muted-foreground/50">
            Scores and improvements vary by student profile, starting level, test date, and practice consistency.
          </p>
        </footer>

        <div className="fixed bottom-4 right-4 z-[110] sm:bottom-5 sm:right-5">
          <AdmissionsConsultationForm label="Chat with us" service="Test Prep" variant="floating" />
        </div>
      </main>
    </>
  );
}

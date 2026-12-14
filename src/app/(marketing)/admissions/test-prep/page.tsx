"use client";

import Link from "next/link";
import { AdmissionsSubnav } from "../subnav";
import { BookOpen, Clock, Target, TrendingUp, Star } from "lucide-react";
import { AdmissionsConsultationForm } from "../consultation-form";

const TESTS = [
  { name: "SAT", desc: "US undergraduate admission", region: "US" },
  { name: "GRE", desc: "Graduate school", region: "Global" },
  { name: "GMAT", desc: "Business school", region: "Global" },
  { name: "IELTS", desc: "English proficiency", region: "UK" },
  { name: "TOEFL iBT", desc: "English proficiency", region: "US" },
  { name: "ACT", desc: "US undergraduate admission", region: "US" },
  { name: "AP", desc: "Advanced Placement exams", region: "US" },
  { name: "DET", desc: "Duolingo English Test", region: "Global" },
  { name: "ESAT", desc: "UK engineering and science", region: "UK" },
  { name: "PTE", desc: "English proficiency", region: "Global" },
];

const FEATURES = [
  { title: "Test-specific tutors", desc: "Tutors who teach one test well: its question types, timing and the mistakes that cost the most marks.", icon: BookOpen },
  { title: "One-to-one sessions", desc: "Each session works on the sections where you are losing marks, not a fixed syllabus.", icon: Target },
  { title: "Drills and full mocks", desc: "Section drills during the week and full timed mocks before the test, to build speed and accuracy.", icon: Clock },
  { title: "Score tracking", desc: "Every mock is logged against your target score, so you can see which sections are moving and adjust the plan.", icon: TrendingUp },
];

const PROCESS = [
  { step: "01", title: "Diagnose", desc: "A diagnostic mock shows your starting score and the sections that need the most work." },
  { step: "02", title: "Plan", desc: "A weekly plan built around your test date and target score." },
  { step: "03", title: "Practice", desc: "One-to-one sessions and drills on the sections where marks are being lost." },
  { step: "04", title: "Perform", desc: "Final timed mocks and a test-day plan, so nothing on the day is a surprise." },
];

const RESULTS = [
  { name: "Ketan Kanish", test: "SAT", score: "1560", improvement: "+180", country: "IN" },
  { name: "Tania Sharma", test: "IELTS", score: "8.5", improvement: "+1.5", country: "IN" },
  { name: "Vivan Jindal", test: "GRE", score: "335", improvement: "+22", country: "IN" },
  { name: "Saanvi Sharma", test: "TOEFL", score: "118", improvement: "+14", country: "IN" },
];

const STATS = [
  { value: "500+", label: "Students trained" },
  { value: "95%", label: "Reach their target score" },
  { value: "+150", label: "Average SAT improvement" },
  { value: "10", label: "Tests covered" },
];

export default function TestPrepPage() {
  return (
    <>
      <style>{`
        body:has(main[data-page="test-prep"]) footer {
          display: none !important;
        }

        body:has(main[data-page="test-prep"]) main.flex-1 {
          flex: 0 0 auto !important;
        }

        body:has(main[data-page="test-prep"]) div.fixed:has(.ai-widget-ring) {
          display: none !important;
        }
      `}</style>

      <main data-page="test-prep" className="min-h-screen bg-background text-foreground">
        <AdmissionsSubnav active="test-prep" />

        {/* HERO */}
        <section className="relative overflow-hidden pb-14 pt-8 md:pb-20 md:pt-12">
          <div aria-hidden className="mk-hero-bg pointer-events-none absolute inset-0" />
          <div className="mk-container relative">
            <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
              <div className="lg:col-span-7">
                <p className="mk-eyebrow">Test preparation</p>
                <h1 className="mt-5 text-[2.5rem] font-extrabold leading-[1.03] tracking-[-0.035em] text-balance md:text-6xl xl:text-[4.25rem]">
                  One-to-one test prep for <span className="text-primary">SAT, IELTS, GRE and more.</span>
                </h1>
                <p className="mt-5 max-w-xl text-[1.0625rem] leading-[1.75] text-muted-foreground text-pretty md:text-lg">
                  Tutoring for SAT, ACT, AP, IELTS, TOEFL, PTE, Duolingo, GRE, GMAT and ESAT. Every student starts with a diagnostic mock, gets a weekly plan built around their test date and target score, and practises under timed conditions.
                </p>
                <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                  <AdmissionsConsultationForm label="Book a consultation" service="Test Prep" />
                  <Link
                    href="#tests"
                    className="inline-flex h-14 w-full items-center justify-center rounded-xl border border-border bg-card px-7 text-base font-bold text-foreground shadow-[0_1px_2px_rgba(11,21,48,0.05)] transition-all hover:border-primary/40 hover:text-primary sm:w-auto"
                  >
                    See the tests we cover
                  </Link>
                </div>
              </div>

              <div className="lg:col-span-5">
                <dl className="no-accent-cycle grid grid-cols-2 overflow-hidden rounded-[1.5rem] border border-border bg-card shadow-[0_1px_2px_rgba(11,21,48,0.04),0_30px_60px_-30px_rgba(28,71,168,0.35)]">
                  {STATS.map((stat, i) => (
                    <div
                      key={stat.label}
                      className={`px-5 py-7 sm:px-7 sm:py-8 ${i % 2 === 1 ? "border-l border-border/70" : ""} ${i >= 2 ? "border-t border-border/70" : ""}`}
                    >
                      <dt className="text-3xl font-bold tracking-[-0.03em] text-primary sm:text-4xl">{stat.value}</dt>
                      <dd className="mt-1.5 text-[13px] leading-snug text-muted-foreground">{stat.label}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          </div>
        </section>

        {/* TESTS */}
        <section id="tests" className="scroll-mt-24 bg-card py-16 md:py-24">
          <div className="mk-container">
            <div className="max-w-3xl">
              <p className="mk-eyebrow">Tests we cover</p>
              <h2 className="mk-title mt-4">Ten tests, each with its own tutors</h2>
              <p className="mk-intro mt-4">Admission tests, English proficiency tests and subject exams for universities in the US, UK and beyond.</p>
            </div>
            <div className="no-accent-cycle mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {TESTS.map((test) => (
                <div key={test.name} className="mk-card mk-card-hover bg-background p-5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-lg font-bold tracking-[-0.01em]">{test.name}</span>
                    <span className="rounded-md bg-accent px-1.5 py-0.5 font-mono text-[10px] font-bold text-primary">{test.region}</span>
                  </div>
                  <p className="mt-2 text-[13px] leading-snug text-muted-foreground">{test.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* RESULTS */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <div className="max-w-3xl">
              <p className="mk-eyebrow">Results</p>
              <h2 className="mk-title mt-4">Recent score improvements</h2>
            </div>
            <div className="no-accent-cycle mt-10 grid grid-cols-2 gap-4 md:grid-cols-4">
              {RESULTS.map((r) => (
                <div key={r.name} className="mk-card p-5 md:p-6">
                  <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{r.test}</p>
                  <p className="mt-2 text-3xl font-bold tracking-[-0.03em] text-foreground md:text-4xl">{r.score}</p>
                  <span className="mt-3 inline-flex rounded-full bg-accent px-2.5 py-1 text-xs font-bold text-primary">{r.improvement} points</span>
                  <p className="mt-4 border-t border-border/70 pt-3 text-sm font-semibold text-foreground/85">{r.name}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section className="bg-card py-16 md:py-24">
          <div className="mk-container">
            <div className="max-w-3xl">
              <p className="mk-eyebrow">How it works</p>
              <h2 className="mk-title mt-4">How test prep works at IB Gram</h2>
            </div>
            <div className="no-accent-cycle mt-10 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
              {FEATURES.map((f) => (
                <article key={f.title} className="mk-card mk-card-hover bg-background p-6">
                  <span className="mk-icon">
                    <f.icon className="size-[18px]" />
                  </span>
                  <h3 className="mt-5 text-lg font-bold tracking-[-0.01em]">{f.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{f.desc}</p>
                </article>
              ))}
            </div>

            <ol className="no-accent-cycle relative mt-16 grid gap-8 lg:grid-cols-4 lg:gap-6">
              <span aria-hidden className="absolute left-5 right-0 top-5 hidden h-px bg-gradient-to-r from-primary/40 via-primary/20 to-transparent lg:block" />
              <span aria-hidden className="absolute bottom-5 left-5 top-5 w-px bg-gradient-to-b from-primary/40 to-primary/5 lg:hidden" />
              {PROCESS.map((step) => (
                <li key={step.step} className="relative flex gap-5 lg:block">
                  <span className="relative z-10 grid size-10 shrink-0 place-items-center rounded-full bg-primary font-mono text-xs font-bold text-primary-foreground shadow-[0_0_0_6px_var(--card)]">
                    {step.step}
                  </span>
                  <div className="lg:mt-5">
                    <h3 className="text-xl font-bold tracking-[-0.015em]">{step.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.desc}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* TESTIMONIALS */}
        <section className="py-16 md:py-24">
          <div className="mk-container">
            <div className="max-w-3xl">
              <p className="mk-eyebrow">Students</p>
              <h2 className="mk-title mt-4">What students say</h2>
            </div>
            <div className="no-accent-cycle mt-10 grid gap-5 md:grid-cols-3">
              {[
                { quote: "My SAT score went from 1380 to 1540 in 8 weeks. The structured approach and targeted drills made all the difference.", name: "Sarah Yadav", test: "SAT 1540", location: "Delhi" },
                { quote: "IB Gram's IELTS tutor knew exactly where I was losing marks. Went from 7.0 to 8.5 before my UK application deadline.", name: "Bhavya Puri", test: "IELTS 8.5", location: "Gurugram" },
                { quote: "The GRE prep was methodical and data-driven. I could see my progress week by week. Scored 335 and got into my dream programme.", name: "Akshat Raut", test: "GRE 335", location: "Mumbai" },
              ].map((t) => (
                <figure key={t.name} className="mk-card flex flex-col p-6 md:p-7">
                  <div className="flex gap-0.5 text-secondary" role="img" aria-label="5 out of 5">
                    {[...Array(5)].map((_, i) => <Star key={i} className="size-4 fill-current" aria-hidden />)}
                  </div>
                  <blockquote className="mt-4 text-[15px] leading-relaxed text-foreground/85">&ldquo;{t.quote}&rdquo;</blockquote>
                  <figcaption className="mt-auto flex items-center justify-between gap-3 border-t border-border/70 pt-5">
                    <span>
                      <span className="block text-sm font-bold text-foreground">{t.name}</span>
                      <span className="block text-xs text-muted-foreground">{t.location}</span>
                    </span>
                    <span className="rounded-full bg-accent px-3 py-1 text-xs font-bold text-primary">{t.test}</span>
                  </figcaption>
                </figure>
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
                <h2 className="text-3xl font-bold tracking-[-0.03em] text-balance md:text-5xl md:leading-[1.08]">Ready to plan your test prep?</h2>
                <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-white/80 md:text-lg">
                  Start with a short consultation. We look at your test date, target score and current level, then suggest a weekly plan.
                </p>
                <div className="mt-8 flex justify-center">
                  <AdmissionsConsultationForm label="Book a consultation" service="Test Prep" variant="light" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="fixed bottom-4 right-4 z-[110] flex items-center gap-2 sm:bottom-5 sm:right-5">
          <AdmissionsConsultationForm label="Chat with us" service="Test Prep" variant="floating" />
        </div>
      </main>
    </>
  );
}

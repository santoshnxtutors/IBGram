import type { ComponentType, ReactNode } from "react";
import { Star, ClipboardCheck, Target, CalendarCheck, MessageCircle, ShieldCheck, Laptop, CheckCircle2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { BookDemoButton } from "@/components/booking/BookDemoButton";
import { BookDemoCta } from "@/components/booking/BookDemoCta";
import { HeroFlagSlider } from "./HeroFlagSlider";

type HeroItem = { title: string; desc: string; icon: ComponentType<{ className?: string }> };

type HeroProps = {
  badge?: ReactNode;
  title?: string;
  intro?: string;
  /** The bold phrase in the trust line under the CTAs. */
  trustFocus?: string;
  panelHeading?: string;
  items?: HeroItem[];
  defaultCurriculum?: "IB" | "IGCSE" | "Both";
};

const IB_ITEMS: HeroItem[] = [
  { title: "Subject-level tutor matching", icon: Target, desc: "Matched by programme, subject, level, weak areas and your school's calendar." },
  { title: "Syllabus-aware tutoring", icon: ClipboardCheck, desc: "Math AA, Math AI, Physics, Chemistry, Economics, English and more, to the current syllabus." },
  { title: "Lessons in your time zone", icon: CalendarCheck, desc: "Online worldwide around school hours, with home and hybrid options where tutors are local." },
  { title: "Parent communication", icon: MessageCircle, desc: "Clear updates on what was covered, what needs practice and the next step." },
];

export function Hero({
  badge = "Trusted IB and IGCSE tutor matching for families worldwide",
  title = "Find IB and IGCSE tutors worldwide who know your syllabus and school.",
  intro = "IB Gram connects families across 15+ countries with IB and IGCSE tutors for PYP, MYP and DP, covering Math AA and AI, Physics, Chemistry, Biology, Economics and English at HL and SL. Online lessons run in your time zone, with home and hybrid options where tutors are local, plus IA, Extended Essay, TOK and past-paper revision before the May and November sessions.",
  trustFocus = "IB and IGCSE assessments",
  panelHeading = "Support built around how IB and IGCSE students study, wherever they are",
  items = IB_ITEMS,
  defaultCurriculum,
}: HeroProps = {}) {
  return (
    <section className="relative overflow-hidden pt-6 pb-14 lg:pt-10 lg:pb-20">
      <div aria-hidden className="mk-hero-bg pointer-events-none absolute inset-0" />

      <div className="relative z-10 mx-auto w-full max-w-[1560px] px-4 sm:px-6 lg:pl-8 xl:pl-12 lg:pr-10">
        <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="space-y-8 lg:col-span-7">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/90 px-3 py-1.5 text-[11px] font-semibold text-foreground/80 shadow-[0_1px_2px_rgba(11,21,48,0.05)] sm:text-xs md:text-[13px]">
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-full rounded-full bg-secondary/50 motion-safe:animate-ping" />
                  <span className="relative inline-flex size-2 rounded-full bg-secondary" />
                </span>
                {badge}
              </div>

              <h1 className="mt-5 max-w-5xl text-[2.5rem] font-extrabold leading-[1.03] tracking-[-0.035em] text-foreground text-balance md:text-6xl lg:text-[4.5rem]">
                {title}
              </h1>

              <p className="mt-5 max-w-[68ch] text-[1.0625rem] leading-[1.75] text-muted-foreground text-pretty md:text-lg">
                {intro}
              </p>

              <ul className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] font-semibold text-foreground/75">
                <li className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" /> Verified tutor profiles</li>
                <li className="flex items-center gap-2"><Laptop className="size-4 text-primary" /> Home · Online · Hybrid</li>
                <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-primary" /> Subject-first matching</li>
              </ul>
            </div>

            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
              <BookDemoCta
                className={buttonVariants({
                  size: "lg",
                  className:
                    "group h-14 rounded-xl bg-primary px-9 text-base font-bold text-primary-foreground shadow-[0_10px_24px_-10px_rgba(28,71,168,0.6)] transition-all hover:-translate-y-px hover:bg-primary/95 hover:shadow-[0_14px_30px_-10px_rgba(28,71,168,0.7)] md:text-lg",
                })}
              />
              <BookDemoButton
                defaultCurriculum={defaultCurriculum}
                className="inline-flex h-14 items-center justify-center gap-2 rounded-xl border border-border bg-card px-8 text-base font-bold text-foreground shadow-[0_1px_2px_rgba(11,21,48,0.05)] transition-all hover:border-primary/40 hover:text-primary md:text-lg"
              />
            </div>

            <div className="flex flex-col gap-4 border-t border-border/70 pt-7 sm:flex-row sm:items-center sm:gap-5">
              <HeroFlagSlider />
              <div>
                <div className="flex items-center gap-0.5 text-secondary" role="img" aria-label="Rated 5 out of 5">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Star key={i} className="size-4 fill-current" aria-hidden />
                  ))}
                </div>
                <p className="mt-1 text-sm font-medium leading-snug text-foreground/85">
                  Trusted by families preparing for <strong className="font-semibold text-foreground">{trustFocus}</strong> across Asia, the Middle East, Europe, North America and Oceania in <span className="font-bold text-primary">15+ countries</span>.
                </p>
              </div>
            </div>
          </div>

          {/* One elevated panel with hairline rows reads calmer than four separate boxes. */}
          <div className="lg:col-span-5">
            <div className="relative overflow-hidden rounded-[1.75rem] border border-border bg-card shadow-[0_1px_2px_rgba(11,21,48,0.04),0_30px_60px_-30px_rgba(28,71,168,0.35)]">
              <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-primary via-primary to-secondary" />
              <div className="px-6 pb-5 pt-7 md:px-8">
                <h2 className="mk-eyebrow">Why IB Gram?</h2>
                <p className="mt-3 text-2xl font-bold leading-tight tracking-[-0.02em] text-foreground text-balance md:text-[1.75rem]">
                  {panelHeading}
                </p>
              </div>
              <ul className="divide-y divide-border/70 border-t border-border/70">
                {items.map((item, i) => (
                  <li key={item.title} className="group flex gap-4 px-6 py-5 transition-colors hover:bg-accent/40 md:px-8">
                    <span className="mk-icon">
                      <item.icon className="size-[18px]" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-[15px] font-bold text-foreground">{item.title}</h3>
                        <span className="font-mono text-[11px] font-medium text-muted-foreground/70">0{i + 1}</span>
                      </div>
                      <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{item.desc}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

import { CheckCircle2, Target, ShieldCheck } from "lucide-react";

export function SEOPlatformInfo() {
  return (
    <section id="how-it-works" className="relative scroll-mt-24 overflow-hidden bg-background py-14 md:py-20">

      <div className="mk-container relative z-10">
        <div
          className="flex flex-col lg:flex-row gap-12 lg:gap-20 relative z-10"
        >
            {/* Left Column - Platform Overview */}
            <div className="flex-1 w-full relative">
              <p className="mk-eyebrow">How IB Gram works</p>
              <h2 className="mk-title mt-4 mb-6">
                Tutor matching worldwide
              </h2>
              <div className="space-y-4 text-base/relaxed text-muted-foreground">
                <p>
                  IB Gram helps parents and students review tutor options worldwide. Families connect with us from international schools across Asia, the Middle East, Europe, Africa, the Americas and Oceania. The focus stays practical: curriculum fit, subject level, preferred tutoring mode, schedule and the kind of academic support the student actually needs.
                </p>
                <p>
                  Instead of browsing long tutor lists, families share a requirement and receive a smaller shortlist to consider. Matching looks at subject expertise, board alignment, time zone overlap, availability, budget and reliability signals.
                </p>
                <p>
                  For IB and IGCSE families, this can include PYP, MYP, DP, Math AA, Math AI, Physics, Chemistry, Biology, Economics, Business Management, Computer Science, English and other subject needs, alongside Extended Essay, Internal Assessment, TOK and CAS guidance. We also support A Level, AP, American and British curriculum students preparing for school assessments and university applications.
                </p>
                <p>
                  Online tutoring makes distance irrelevant: a DP student in Dubai, Singapore, London, Toronto or Nairobi can work with a specialist teacher based anywhere, in a slot that fits the family&apos;s local evening. Where a family prefers in-person support, we look at home tutoring feasibility in their own city. Parents can use the first session to check teaching clarity, pace and comfort before committing further.
                </p>
              </div>

              <div className="mt-6 space-y-3">
                {[
                  "Tutor options for home, online and hybrid learning in any country, where available.",
                  "Support for IB, IGCSE, A Level, AP, PYP, MYP, DP and subject-specific revision.",
                  "Sessions scheduled around the student's own time zone and school calendar.",
                  "English-medium teaching by default, with other languages available on request.",
                  "Shortlisting based on subject, level, schedule, mode and family requirements."
                ].map((point, i) => (
                  <div key={i} className="flex items-start gap-2.5">
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-secondary" />
                    <span className="text-sm font-medium text-foreground/85">{point}</span>
                  </div>
                ))}
              </div>
            </div>


            {/* Right Column - How it Works */}
            <div className="mk-card relative w-full flex-1 self-start p-6 md:p-8 lg:sticky lg:top-24">
              <div className="mb-4 flex items-center gap-3">
                <span className="mk-icon">
                  <Target className="size-[18px]" />
                </span>
                <h2 className="text-xl font-bold leading-tight tracking-[-0.01em] text-foreground md:text-2xl">
                  How tutor matching works
                </h2>
              </div>

              <p className="mb-6 text-[15px]/relaxed text-muted-foreground">
                Matching works best when the requirement is specific. Share the curriculum, subject, level, school and its country, exam session, deadlines, weak areas, preferred schedule, your city and time zone, and whether you need home, online or hybrid tutoring.
              </p>

              <div className="divide-y divide-border/60 border-t border-border/60">
                {[
                  "Subject expertise and teaching experience",
                  "Curriculum alignment for IB, IGCSE, A Level, AP and other school systems",
                  "Programme and level fit, including PYP, MYP, DP, HL and SL",
                  "Exam board and session fit, including May and November DP sessions",
                  "Time zone overlap and workable weekly slots for online tutoring",
                  "Location feasibility for home tutoring and online readiness",
                  "Coursework support for Internal Assessments, Extended Essay and TOK",
                  "Teaching clarity, communication style and parent feedback",
                  "Reliability, consistency and profile verification",
                  "Budget alignment, local currency and first-session comfort"
                ].map((point, i) => (
                  <div key={i} className="flex items-start gap-3 py-3">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                    <span className="text-sm font-medium leading-snug text-foreground/80">{point}</span>
                  </div>
                ))}
              </div>
            </div>
        </div>
      </div>
    </section>
  );
}

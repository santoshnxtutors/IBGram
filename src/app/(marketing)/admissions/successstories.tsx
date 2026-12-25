import Image from "next/image";
import { AdmissionsSubnav } from "./subnav";
import { AdmissionsConsultationForm } from "./consultation-form";

const STORY_COUNT = 30;
const STORY_DIR = "/Admission/success-stories";
const stories = Array.from({ length: STORY_COUNT }, (_, i) => i + 1);

export default function SuccessStoriesPage() {
  return (
    <>
      <style>{`
        body:has(main[data-page="admissions-success-stories"]) footer { display: none !important; }
        body:has(main[data-page="admissions-success-stories"]) main.flex-1 { flex: 0 0 auto !important; }
        body:has(main[data-page="admissions-success-stories"]) { overflow-x: clip; }
        body:has(main[data-page="admissions-success-stories"]) div.fixed:has(.ai-widget-ring) { display: none !important; }
      `}</style>

      <main data-page="admissions-success-stories" className="no-accent-cycle min-h-screen bg-background text-foreground">
        <AdmissionsSubnav active="success-stories" />

        {/* ═══ HEADER ═══ */}
        <section className="border-b border-border/40 bg-card">
          <div className="mx-auto max-w-7xl px-5 pb-10 pt-8 text-center sm:px-8 md:pb-14 md:pt-12">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/15 bg-primary/5 px-3.5 py-1.5">
              <span className="size-1.5 rounded-full bg-primary/60" />
              <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-primary">Success stories</span>
            </div>
            <h1 className="mx-auto mt-5 max-w-3xl text-[clamp(1.875rem,1.2rem+2.8vw,3.25rem)] font-extrabold tracking-[-0.03em]">
              Where our students got in
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-[14px] leading-relaxed text-muted-foreground sm:text-[15px]">
              A snapshot of students supported through our collaboration with Ethos Education — showcasing their admissions journeys, programmes, and the universities they joined.
            </p>
          </div>
        </section>

        {/* ═══ GRID ═══ */}
        <section className="border-b border-border/40">
          <div className="mx-auto max-w-7xl px-5 py-12 sm:px-8 md:py-20">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {stories.map((n) => (
                <article
                  key={n}
                  className="group overflow-hidden rounded-2xl border border-border/50 bg-card transition-all hover:-translate-y-0.5 hover:border-primary/20 hover:shadow-[0_8px_24px_-10px_rgba(28,71,168,0.1)]"
                >
                  <div className="relative aspect-[4/5]">
                    <Image
                      src={`${STORY_DIR}/${n}.png`}
                      alt={`IB Gram admissions success story ${n}`}
                      fill
                      sizes="(min-width: 1280px) 18vw, (min-width: 1024px) 22vw, (min-width: 640px) 30vw, 45vw"
                      className="object-contain p-2.5"
                    />
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ CTA ═══ */}
        <section className="bg-primary py-16 text-center text-primary-foreground md:py-24">
          <div className="mx-auto max-w-2xl px-5 sm:px-8">
            <h2 className="text-[clamp(1.5rem,1rem+2.4vw,2.75rem)] font-extrabold leading-[1.08] tracking-[-0.03em]">
              Planning your own university applications?
            </h2>
            <p className="mx-auto mt-4 max-w-md text-[15px] leading-relaxed text-primary-foreground/60">
              Talk to our admissions team about building a realistic, well-supported plan for your applications.
            </p>
            <div className="mt-7 flex justify-center">
              <AdmissionsConsultationForm label="Book a consultation" service="Admissions Consulting" variant="light" />
            </div>
          </div>
        </section>

        <footer className="border-t border-border/40 py-6">
          <p className="text-center text-[11px] text-muted-foreground/50">
            Outcomes vary by student profile, academic record, deadlines, university requirements, and application quality.
          </p>
        </footer>
      </main>
    </>
  );
}

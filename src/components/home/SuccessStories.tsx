"use client";

import { BookOpenCheck, GraduationCap, Target } from "lucide-react";
import Image from "next/image";

import { useDragCarousel } from "@/components/home/use-drag-carousel";

type Story = {
  id: number | string;
  name: string;
  subject: string;
  focus: string;
  outcome: string;
  nextStep: string;
  accent: string;
  image: string;
  imageAlt: string;
};

const fallbackStories: Story[] = [
  {
    id: 1,
    name: "IB Math AA HL success story",
    subject: "IB DP Mathematics",
    focus: "Student story",
    outcome: "A student moved from scattered revision to a weekly plan with timed practice, error logs and clearer topic priorities.",
    nextStep: "Revision structure, exam practice and progress check-ins",
    accent: "text-primary border-primary/20 bg-primary/10",
    image: "/student_sophia_usa_review_avatar.png",
    imageAlt: "Student success story for IB Mathematics",
  },
  {
    id: 2,
    name: "Physics IA success story",
    subject: "IB DP Physics",
    focus: "Student story",
    outcome: "A student refined the IA direction with a narrower research question, cleaner data planning and steadier feedback cycles.",
    nextStep: "IA planning, data checks and paper practice",
    accent: "text-amber-800 border-secondary/20 bg-secondary/10",
    image: "/student_malik_dubai_review_avatar.png",
    imageAlt: "Student success story for IB Physics",
  },
  {
    id: 3,
    name: "Economics writing success story",
    subject: "IB DP Economics",
    focus: "Student story",
    outcome: "A student improved response planning with stronger diagrams, real-world examples and clearer paragraph structure.",
    nextStep: "10-mark and 15-mark response practice",
    accent: "text-primary border-primary/20 bg-primary/10",
    image: "/student_sarah_london_review_avatar.png",
    imageAlt: "Student success story for IB Economics",
  },
  {
    id: 4,
    name: "IGCSE Chemistry success story",
    subject: "Cambridge IGCSE Chemistry",
    focus: "Student story",
    outcome: "A student built a calmer revision plan around stoichiometry, organic chemistry and data-based questions.",
    nextStep: "Topic practice and revision checklist",
    accent: "text-amber-800 border-secondary/20 bg-secondary/10",
    image: "/student_sophia_usa_review_avatar.png",
    imageAlt: "Student success story for IGCSE Chemistry",
  },
];

export function SuccessStories({ items }: { items?: Story[] }) {
  const stories = Array.isArray(items) && items.length > 0 ? items : fallbackStories;
  const total = stories.length;
  const { itemsToShow, safeActiveIdx, setActiveIdx, maxIdx, dragHandlers } = useDragCarousel(total, {
    mobile: 1,
    tablet: 2,
    desktop: 3,
  });

  return (
    <section className="relative overflow-hidden bg-background py-14 md:py-20" aria-labelledby="success-heading">
      <div className="mk-container relative z-10">
        <div className="text-left mb-8 max-w-4xl">
          <p className="mk-eyebrow">Success stories</p>
          <h2 id="success-heading" className="mk-title mt-4">
            Student success stories
          </h2>
          <p className="mk-intro mt-4 max-w-2xl">
            Real IB Gram student journeys, shared with consent: the subject, where the student started and the support that helped them plan better and understand more.
          </p>
        </div>

        <div className="relative max-w-full group/carousel">
          <div
            className="overflow-hidden cursor-grab active:cursor-grabbing"
            {...dragHandlers}
          >
            <div
              className="flex gap-4 transition-transform duration-300 ease-out md:gap-6"
              style={{ transform: `translate3d(-${safeActiveIdx * (100 / itemsToShow)}%, 0, 0)` }}
            >
              {stories.map((story) => (
                <div
                  key={story.id}
                  className="w-full sm:w-[calc(50%-12px)] lg:w-[calc(33.333%-16px)] shrink-0 select-none"
                >
                  <article className="mk-card mk-card-hover group pointer-events-none relative h-full min-h-[340px] overflow-hidden p-6 sm:pointer-events-auto md:p-7">
                    <div className="absolute right-5 top-5 h-28 w-28 overflow-hidden rounded-2xl border border-border bg-muted/30 shadow-[0_12px_28px_-14px_rgba(11,21,48,0.4)] md:h-32 md:w-32">
                      {story.image ? (
                        <Image
                          src={story.image}
                          alt={story.imageAlt}
                          fill
                          sizes="(max-width: 768px) 112px, 128px"
                          className="object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-primary">
                          <Target className="size-8" />
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-background/35 via-transparent to-transparent" />
                    </div>

                    <div className="mb-7 flex items-center justify-between gap-4 pr-32 md:pr-36">
                      <span className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] ${story.accent}`}>
                        {story.focus}
                      </span>
                    </div>

                    <div className="max-w-[calc(100%-7rem)] md:max-w-[calc(100%-8rem)]">
                      <h3 className="text-xl font-bold leading-tight tracking-[-0.01em] text-foreground">{story.name}</h3>
                      <p className="mt-2 text-xs font-semibold uppercase tracking-[0.14em] text-primary">{story.subject}</p>
                    </div>

                    <p className="mt-7 text-sm leading-relaxed text-muted-foreground">
                      {story.outcome}
                    </p>

                    <div className="mt-7 flex items-start gap-2 text-xs font-bold text-foreground/75 pt-5 border-t border-border/70">
                      <BookOpenCheck className="size-4 text-secondary shrink-0 mt-0.5" />
                      <span>{story.nextStep}</span>
                    </div>

                    <div className="mt-4 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                      <GraduationCap className="size-4 text-primary" />
                      <span>Published with consent; individual results may vary</span>
                    </div>
                  </article>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-start gap-2 mt-8">
          {Array.from({ length: maxIdx + 1 }).map((_, i) => (
            <button
              key={i}
              onClick={() => setActiveIdx(i)}
              className={`group flex h-6 items-center justify-center rounded-full ${safeActiveIdx === i ? "w-8" : "w-6"}`}
              aria-label={`Student success story ${i + 1}`}
            >
              <span
                className={`h-1 rounded-full transition-all duration-500 ${
                  safeActiveIdx === i ? "w-8 bg-secondary" : "w-1.5 bg-border group-hover:bg-secondary/40"
                }`}
              />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

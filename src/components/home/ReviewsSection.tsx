"use client";

import { Quote, ShieldCheck, Star } from "lucide-react";

import { useDragCarousel } from "@/components/home/use-drag-carousel";
import { fallbackReviews, type Review } from "@/components/home/review-data";

export { fallbackReviews };
export type { Review };

export function ReviewsSection({
  items,
  heading,
  intro,
}: {
  items?: Review[];
  /** Single-colour heading override. Country/city pages pass a location-specific one. */
  heading?: string;
  intro?: string;
}) {
  const reviews = Array.isArray(items) && items.length > 0 ? items : fallbackReviews;
  const { itemsToShow, safeActiveIdx, setActiveIdx, maxIdx, dragHandlers } = useDragCarousel(reviews.length, {
    mobile: 1,
    tablet: 2,
    desktop: 3,
    wide: 4,
  });
  return (
    <section className="relative overflow-hidden bg-background py-14 md:py-20">
      <div className="mk-container relative">
        <div className="mb-10 max-w-2xl text-left">
          <p className="mk-eyebrow">Student and parent reviews</p>
          <h2 className="mk-title mt-4">
            {heading ?? "Stories from families using IB Gram"}
          </h2>
          <p className="mk-intro mt-4">
            {intro ??
              "Short, practical feedback from students and parents about tutor fit, revision structure and communication."}
          </p>
        </div>

        <div
          className="overflow-hidden cursor-grab active:cursor-grabbing"
          {...dragHandlers}
        >
          <div
            className="flex gap-4 transition-transform duration-300 ease-out md:gap-5"
            style={{ transform: `translate3d(-${safeActiveIdx * (100 / itemsToShow)}%, 0, 0)` }}
          >
          {reviews.map((review) => (
            <article
              key={review.id}
              className="mk-card mk-card-hover flex h-auto w-full shrink-0 select-none flex-col p-6 md:w-[calc(50%-10px)] md:p-7 lg:w-[calc(33.333%-14px)] xl:w-[calc(25%-15px)]"
            >
              <div className="mb-6 flex items-start justify-between gap-4">
                <Quote className="size-7 fill-primary/10 text-primary/70" aria-hidden />
                <div className="flex gap-1" role="img" aria-label={`${review.rating} star review`}>
                  {Array.from({ length: review.rating }).map((_, i) => (
                    <Star key={i} className="size-3.5 text-secondary fill-current" aria-hidden />
                  ))}
                </div>
              </div>

              <p className="mb-7 text-[15px] leading-relaxed text-foreground/85">
                &ldquo;{review.text}&rdquo;
              </p>

              <div className="mt-auto flex items-center gap-3 border-t border-border/70 pt-5">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-primary" aria-hidden>
                  {review.name.charAt(0)}
                </span>
                <div>
                <div className="text-sm font-bold text-foreground">{review.name}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <ShieldCheck className="size-3.5 text-primary" />
                  <span>{review.location} review</span>
                </div>
                </div>
              </div>
            </article>
          ))}
          </div>
        </div>

        <div className="flex justify-start gap-2 mt-8">
          {Array.from({ length: maxIdx + 1 }).map((_, i) => (
            <button
              key={i}
              onClick={() => setActiveIdx(i)}
              className={`group flex h-6 items-center justify-center rounded-full ${safeActiveIdx === i ? "w-8" : "w-6"}`}
              aria-label={`Reviews page ${i + 1}`}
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

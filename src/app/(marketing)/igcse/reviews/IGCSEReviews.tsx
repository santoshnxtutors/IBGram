import { Quote, ShieldCheck, Star } from "lucide-react";
import { igcseReviews } from "../content";

export function IGCSEReviews() {
  return (
    <section className="bg-background py-14 md:py-20" id="igcse-reviews">
      <div className="mk-container relative">
        <div className="mx-auto mb-12 max-w-3xl text-center">
          <p className="mk-eyebrow mb-4 justify-center">Parent and student context</p>
          <h2 className="mk-title">
            What realistic IGCSE support feels like
          </h2>
          <p className="mk-intro mt-4">
            The goal is not to promise grades. It is to make the next study step clearer, measurable and easier to discuss at home.
          </p>
        </div>

        <div className="grid gap-5 md:grid-cols-3">
          {igcseReviews.map((review) => (
            <article key={review.name} className="mk-card mk-card-hover flex flex-col p-6 md:p-7">
              <div className="mb-6 flex items-start justify-between gap-4">
                <Quote className="size-7 fill-primary/10 text-primary/70" aria-hidden />
                <div className="flex gap-1" aria-label="5 star review">
                  {Array.from({ length: 5 }).map((_, index) => (
                    <Star key={index} className="size-3.5 fill-current text-secondary" />
                  ))}
                </div>
              </div>
              <p className="mb-7 text-[15px] leading-relaxed text-foreground/85">&ldquo;{review.text}&rdquo;</p>
              <div className="mt-auto border-t border-border/70 pt-5">
                <div className="text-sm font-black text-foreground">{review.name}</div>
                <div className="mt-1 flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
                  <ShieldCheck className="size-3.5 text-primary" />
                  <span>{review.location} context</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}


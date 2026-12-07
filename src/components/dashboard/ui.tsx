import { cn } from "@/lib/utils";

/**
 * What is left of the first dashboard look: `Stars`, for its one caller, the
 * public review form.
 *
 * Both roles have since moved to their own sets — `@/components/student` and
 * `@/components/tutor` — and no dashboard page or panel imports from here any
 * more. Nothing new should. `__tests__/dead-exports.test.ts` is what stops a
 * retired primitive sitting here unused for another month, which is how
 * `StatTile` lasted as long as it did.
 */

/** Rating as filled stars. */
export function Stars({ rating, className }: { rating: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)} aria-label={`${rating} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <svg key={i} viewBox="0 0 20 20" className={cn("size-3.5", i <= Math.round(rating) ? "fill-[#e8780c]" : "fill-border")}>
          <path d="M10 1.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L10 14.9l-5.25 2.75 1-5.85L1.5 7.65l5.9-.85z" />
        </svg>
      ))}
    </span>
  );
}

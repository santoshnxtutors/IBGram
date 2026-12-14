import type { ComponentType } from "react";
import { BookOpenCheck, Globe2, ShieldCheck, UsersRound } from "lucide-react";

type Stat = { icon: ComponentType<{ className?: string }>; label: string; value: string };

const IB_STATS: Stat[] = [
  { icon: BookOpenCheck, label: "PYP, MYP, DP and IGCSE", value: "Curriculum fit" },
  { icon: UsersRound, label: "Subject, level and learning need", value: "Tutor matching" },
  { icon: ShieldCheck, label: "Profile and teaching checks", value: "Verified process" },
  { icon: Globe2, label: "Home, online and hybrid where available", value: "Flexible modes" },
];

/** One bordered strip split by hairlines; the IGCSE page passes its own caption and stats. */
export function TrustIndicators({
  caption = "Practical support for IB and IGCSE families",
  stats = IB_STATS,
  headingLevel: Heading = "h3",
}: {
  caption?: string;
  stats?: Stat[];
  headingLevel?: "h2" | "h3";
} = {}) {
  return (
    <section className="relative z-10 bg-background py-8 md:py-10">
      <div className="mk-container relative">
        <p className="mb-5 text-center text-[11px] font-semibold uppercase tracking-[0.24em] text-muted-foreground">
          {caption}
        </p>
        <div className="mk-card grid grid-cols-1 divide-y divide-border/70 overflow-hidden sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          {stats.map((stat, i) => (
            <div
              key={stat.value}
              className={`flex items-center gap-4 p-5 transition-colors hover:bg-accent/40 ${i % 2 === 1 ? "sm:border-l sm:border-border/70 lg:border-l-0" : ""} ${i >= 2 ? "sm:border-t sm:border-border/70 lg:border-t-0" : ""}`}
            >
              <span className="mk-icon">
                <stat.icon className="size-[18px]" />
              </span>
              <div>
                <Heading className="text-[15px] font-bold leading-tight text-foreground">{stat.value}</Heading>
                <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{stat.label}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

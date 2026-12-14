import type { CSSProperties, ComponentType } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Atom,
  BookMarked,
  Calculator,
  CalendarRange,
  FileText,
  Layers,
  NotebookPen,
  ScanLine,
} from "lucide-react";

type Resource = {
  /** Corner index, like a playing card's rank. */
  rank: string;
  programme: string;
  title: string;
  desc: string;
  icon: ComponentType<{ className?: string }>;
};

const IB_DECK: Resource[] = [
  { rank: "DP", programme: "IB Diploma", title: "IB DP mock exams", desc: "Full timed papers for Maths, Sciences and Economics, set to the current IB guides.", icon: FileText },
  { rank: "IG", programme: "IGCSE", title: "IGCSE mock papers", desc: "Cambridge and Edexcel style mocks by syllabus code, Core and Extended.", icon: BookMarked },
  { rank: "AI", programme: "IB · IGCSE", title: "AI-marked practice tests", desc: "Marked against the mark scheme in minutes, showing the steps where marks were lost.", icon: ScanLine },
  { rank: "Q", programme: "MYP · DP · IGCSE", title: "Topic question banks", desc: "Questions sorted by topic, level and command term, from MYP to DP HL.", icon: Layers },
  { rank: "IA", programme: "IB Diploma", title: "IA and EE toolkit", desc: "Research-question checks, criteria walk-throughs and annotated exemplars.", icon: NotebookPen },
  { rank: "R", programme: "IB · IGCSE", title: "Revision planners", desc: "Week-by-week plans counting down to the May and November sessions.", icon: CalendarRange },
];

export const IGCSE_DECK: Resource[] = [
  { rank: "0580", programme: "Cambridge IGCSE", title: "Maths mock papers", desc: "Core and Extended mocks for 0580 and 0607, with worked mark schemes.", icon: Calculator },
  { rank: "PCB", programme: "Cambridge IGCSE", title: "Science mock papers", desc: "Physics 0625, Chemistry 0620 and Biology 0610, plus ATP practice.", icon: Atom },
  { rank: "AI", programme: "Cambridge · Edexcel", title: "AI-marked practice tests", desc: "Marked against the mark scheme in minutes, showing the steps where marks were lost.", icon: ScanLine },
  { rank: "4MA1", programme: "Pearson Edexcel", title: "Edexcel mock papers", desc: "International GCSE papers for Maths A and B and the Sciences.", icon: FileText },
  { rank: "Q", programme: "Cambridge · Edexcel", title: "Topic question banks", desc: "Questions sorted by syllabus code, topic and paper.", icon: Layers },
  { rank: "R", programme: "Grade 9 · Grade 10", title: "Revision planners", desc: "Countdown plans to the May/June and October/November series.", icon: CalendarRange },
];

// Fan geometry for six cards: rotation, drop at the edges, and the spread on hover.
const FAN = [
  { r: -14, y: "2.1rem", sx: "-84px" },
  { r: -8.5, y: "0.75rem", sx: "-50px" },
  { r: -2.8, y: "0rem", sx: "-17px" },
  { r: 2.8, y: "0rem", sx: "17px" },
  { r: 8.5, y: "0.75rem", sx: "50px" },
  { r: 14, y: "2.1rem", sx: "84px" },
];

function Corner({ rank, Icon, flip }: { rank: string; Icon: Resource["icon"]; flip?: boolean }) {
  return (
    <div className={`absolute flex flex-col items-center gap-1 ${flip ? "bottom-4 right-4 rotate-180" : "left-4 top-4"}`} aria-hidden>
      <span className="font-mono text-[15px] font-bold leading-none tracking-tight">{rank}</span>
      <Icon className="size-3.5 text-secondary" />
    </div>
  );
}

export function ResourcesDeck({
  eyebrow = "Resources · Coming soon",
  heading = "Mock exams and practice tests for IB and IGCSE",
  intro = "We are building a practice library for IB and IGCSE students: full mock papers, AI-marked practice tests, topic question banks and revision planners, written by the tutors who teach these courses. Here is what is coming first.",
  deck = IB_DECK,
}: {
  eyebrow?: string;
  heading?: string;
  intro?: string;
  deck?: Resource[];
} = {}) {
  return (
    <section className="overflow-hidden bg-background py-14 md:py-20" id="resources" aria-labelledby="resources-heading">
      <div className="mk-container relative">
        <div className="mx-auto max-w-3xl text-center">
          <p className="mk-eyebrow justify-center">{eyebrow}</p>
          <h2 id="resources-heading" className="mk-title mt-4">{heading}</h2>
          <p className="mk-intro mx-auto mt-4 max-w-2xl">{intro}</p>
        </div>

        <ul className="mk-hand -mx-4 mt-10 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-6 pt-2 sm:-mx-6 sm:px-6 [scrollbar-width:none] lg:mx-0 lg:mt-12 lg:gap-0 lg:overflow-visible lg:px-0 lg:pb-10 [&::-webkit-scrollbar]:hidden">
          {deck.slice(0, 6).map((card, i) => {
            const dark = i % 2 === 0;
            const fan = FAN[i];
            return (
              <li
                key={card.title}
                className="mk-playcard shrink-0 snap-center"
                style={{ "--r": `${fan.r}deg`, "--y": fan.y, "--sx": fan.sx } as CSSProperties}
              >
                <article
                  className={`relative flex aspect-[5/7] w-[228px] flex-col overflow-hidden rounded-[1.25rem] border p-4 xl:w-[236px] ${
                    dark
                      ? "mk-playcard-navy border-primary/40 bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground"
                  }`}
                >
                  {/* Inset frame, as on a printed card. */}
                  <div
                    aria-hidden
                    className={`pointer-events-none absolute inset-2 rounded-[0.95rem] border ${dark ? "border-white/15" : "border-primary/12"}`}
                  />
                  <Corner rank={card.rank} Icon={card.icon} />
                  <Corner rank={card.rank} Icon={card.icon} flip />

                  <div className="flex flex-1 flex-col items-center justify-center px-4 text-center">
                    <span
                      className={`grid size-14 place-items-center rounded-full border ${
                        dark ? "border-white/20 bg-white/10 text-white" : "border-primary/15 bg-accent text-primary"
                      }`}
                    >
                      <card.icon className="size-6" />
                    </span>
                    <p className={`mt-4 text-[10px] font-semibold uppercase tracking-[0.2em] ${dark ? "text-white/65" : "text-muted-foreground"}`}>
                      {card.programme}
                    </p>
                    <h3 className="mt-1.5 text-[17px] font-bold leading-snug tracking-[-0.01em] text-balance">{card.title}</h3>
                    <p className={`mt-2 text-[12px] leading-relaxed ${dark ? "text-white/75" : "text-muted-foreground"}`}>{card.desc}</p>
                  </div>

                  <div className="flex justify-center pb-5">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] ${
                        dark ? "bg-white/12 text-white" : "bg-secondary/10 text-amber-800"
                      }`}
                    >
                      <span className="size-1.5 rounded-full bg-secondary" aria-hidden />
                      Coming soon
                    </span>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>

        <div className="mk-card mx-auto mt-4 flex max-w-3xl flex-col items-start gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <p className="text-sm leading-relaxed text-foreground/85">
            <strong className="font-semibold text-foreground">Want early access?</strong> Tell us the board, subject and exam
            session, and we will let you know when your set opens.
          </p>
          <Link
            href="/contact-us/"
            className="group inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground transition-all hover:-translate-y-px hover:bg-primary/95 hover:shadow-[0_10px_24px_-10px_rgba(28,71,168,0.6)]"
          >
            Get early access
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
    </section>
  );
}

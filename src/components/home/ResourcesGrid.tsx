import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Check, X } from "lucide-react";

type Tile = { programme: string; title: string; desc: string; art: ReactNode; href: string };
/** `slots[i]` sizes tile i; `pass` sizes the closing pass tile; `dark` = tiles on a dark fill. */
type Library = { heading: ReactNode; intro: string; covers: string[]; tiles: Tile[]; slots: string[]; pass: string; dark: Set<number> };

/* ── Tile artwork: the thing itself, not an icon of it. All decorative. ── */

function PaperStack({ behind, board, level, subject, paper, time, marks }: {
  behind: [string, string];
  board: string;
  level: string;
  subject: string;
  paper: string;
  time: string;
  marks: string;
}) {
  return (
    <div aria-hidden className="mx-auto flex w-full max-w-[25rem] flex-1 flex-col font-mono text-[11px] text-foreground">
      <div className="mx-8 -mb-2 rounded-t-lg bg-white/35 px-4 pb-4 pt-2 font-semibold text-white">{behind[0]}</div>
      <div className="mx-4 -mb-2 rounded-t-lg bg-[#c9d8f7] px-4 pb-4 pt-2 font-semibold">{behind[1]}</div>
      <div className="flex-1 rounded-t-xl bg-white px-5 pt-5 shadow-[0_-12px_30px_-12px_rgba(11,21,48,0.45)] sm:px-6">
        <div className="flex items-start justify-between gap-4 pb-4 sm:pb-0">
          <div>
            <p className="font-semibold text-muted-foreground">{board}</p>
            <p className="mt-1.5 font-sans text-lg font-bold leading-tight tracking-[-0.01em] sm:text-xl">{subject}</p>
            <p className="mt-1 font-sans text-sm font-semibold text-primary">{paper}</p>
          </div>
          <span className="rounded-md bg-foreground px-2 py-1 text-sm font-bold text-white">{level}</span>
        </div>
        <div className="mt-4 hidden justify-between border-y border-foreground/15 py-2 font-semibold sm:flex">
          <span>{time}</span>
          <span>{marks}</span>
        </div>
        <p className="mt-4 hidden font-semibold lg:block">1. [Maximum mark: 5]</p>
        <div className="mt-2 hidden h-24 bg-[repeating-linear-gradient(to_bottom,transparent_0_23px,rgba(11,21,48,0.16)_23px_24px)] lg:block" />
      </div>
    </div>
  );
}

const WORKING = [
  { line: "(x − 2)(x − 3) = 0", mark: "M1", ok: true },
  { line: "x = 2", mark: "A1", ok: true },
  { line: "x = −3", mark: "A0", ok: false },
];

function MarkedWorking() {
  return (
    <div aria-hidden className="rounded-xl border border-border bg-background px-4 py-3 font-mono text-[13px]">
      <div className="flex items-center justify-between gap-3 pb-2">
        <span className="font-semibold">x² − 5x + 6 = 0</span>
        <span className="font-bold text-primary">2 / 3</span>
      </div>
      {WORKING.map(({ line, mark, ok }) => (
        <div key={line} className="flex items-center justify-between gap-3 border-t border-border py-1.5">
          <span className={ok ? "" : "underline decoration-secondary decoration-wavy underline-offset-4"}>{line}</span>
          <span
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${
              ok ? "bg-accent text-primary" : "bg-secondary/15 text-amber-800"
            }`}
          >
            {ok ? <Check className="size-3" /> : <X className="size-3" />}
            {mark}
          </span>
        </div>
      ))}
    </div>
  );
}

function Codes({ codes }: { codes: [string, string, string] }) {
  return (
    <div aria-hidden className="font-mono text-[2rem] font-bold leading-[1.05] tracking-[-0.04em] text-primary sm:text-[2.6rem]">
      <p>{codes[0]}</p>
      <p className="opacity-40">{codes[1]}</p>
      <p className="opacity-20">{codes[2]}</p>
    </div>
  );
}

function CommandTerms() {
  return (
    <div aria-hidden className="flex flex-wrap gap-1.5 text-[12px] font-semibold sm:text-[13px]">
      {["Explain", "Evaluate", "Calculate", "Compare", "Sketch"].map((term, i) => (
        <span
          key={term}
          className={`rounded-lg border px-2.5 py-1 ${i > 2 ? "hidden sm:block" : ""} ${i === 1 ? "border-primary bg-primary text-white" : "border-border bg-background"}`}
        >
          {term}
        </span>
      ))}
    </div>
  );
}

function CriteriaBars() {
  return (
    <div aria-hidden className="space-y-1.5 font-mono text-[12px] font-bold">
      {[["A", "w-full"], ["B", "w-3/4"], ["C", "w-5/6"], ["D", "w-1/2"], ["E", "w-2/3"]].map(([name, width]) => (
        <div key={name} className="flex items-center gap-2.5">
          <span className="w-2">{name}</span>
          <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-primary/12">
            <span className={`block h-full rounded-full bg-primary ${width}`} />
          </span>
        </div>
      ))}
    </div>
  );
}

function Countdown() {
  return (
    <div
      aria-hidden
      className="grid grid-cols-7 gap-1 text-center font-mono text-[11px] font-bold sm:h-32 sm:grid-cols-[repeat(14,minmax(0,1fr))] sm:items-end sm:gap-1.5 sm:text-[12px]"
    >
      {Array.from({ length: 12 }, (_, i) => (
        <span
          key={i}
          className="grid place-items-end justify-center rounded-md bg-white/15 py-1.5 sm:h-(--h)"
          style={{ "--h": `${28 + i * 5}%` } as CSSProperties}
        >
          {12 - i}
        </span>
      ))}
      <span className="col-span-2 grid place-items-end justify-center rounded-md bg-secondary py-1.5 text-secondary-foreground sm:h-full">Exam</span>
    </div>
  );
}

/* ── Content. Tile order is fixed: big, wide, small, small, small, wide. ── */

const AUTO_MARKING = {
  title: "Auto-marked practice tests",
  desc: "Final answers marked the moment you finish, with the mark scheme and a worked solution for every part.",
  art: <MarkedWorking />,
  href: "/resources/ib-igcse-algebra-practice-test/",
};

const IB_LIBRARY: Library = {
  heading: "Mock exams and practice tests for IB and IGCSE",
  intro:
    "Full mock papers, auto-marked practice tests, topic question banks, an IA toolkit and a revision planner, written by the tutors who teach these courses. The first set is live.",
  covers: ["MYP", "IB Diploma", "Cambridge IGCSE"],
  tiles: [
    {
      programme: "IB Diploma",
      title: "IB DP mock exams",
      desc: "A full timed Maths AA SL Paper 1 mock, set to the current guide, marked the moment you finish.",
      href: "/resources/ib-maths-aa-sl-mock-paper-1/",
      art: (
        <PaperStack
          behind={["AA SL · Paper 1", "AA SL · Paper 1"]}
          board="IB Diploma mock"
          level="SL"
          subject="Maths: analysis and approaches"
          paper="Paper 1"
          time="90 minutes"
          marks="80 marks"
        />
      ),
    },
    { programme: "IB · IGCSE", ...AUTO_MARKING },
    {
      programme: "IGCSE",
      title: "IGCSE mock papers",
      desc: "Cambridge 0580 Paper 2, Extended and non-calculator, with worked solutions.",
      art: <Codes codes={["0580", "P2", "EXT"]} />,
      href: "/resources/igcse-maths-0580-paper-2-mock/",
    },
    {
      programme: "MYP",
      title: "Topic question banks",
      desc: "MYP quadratics: a five-rung ladder, six angles on every idea, levels for Criteria A to D.",
      art: <CommandTerms />,
      href: "/resources/myp-maths-quadratics-question-bank/",
    },
    {
      programme: "IB Diploma",
      title: "Maths IA toolkit",
      desc: "Criteria A to E in plain words, a research-question checker and a submission checklist.",
      art: <CriteriaBars />,
      href: "/resources/ib-maths-ia-toolkit/",
    },
    {
      programme: "IB · IGCSE",
      title: "Revision planners",
      desc: "A week-by-week plan to your first exam, built from your subjects and hours.",
      art: <Countdown />,
      href: "/resources/ib-igcse-revision-planner/",
    },
  ],
  // 2 columns on phones, 4 on laptops, 6 on wide screens. The spans fill every row at all three.
  slots: [
    "col-span-2 lg:row-span-2 gap-5 sm:gap-7 pb-0 sm:pb-0 bg-primary bg-[radial-gradient(90%_60%_at_100%_0%,rgba(255,255,255,0.16),transparent_70%)] text-white",
    "col-span-2 justify-between gap-5 border border-border bg-card",
    "flex-col-reverse justify-between gap-5 bg-[#dfe9ff]",
    "flex-col-reverse justify-between gap-5 border border-border bg-card",
    "flex-col-reverse justify-between gap-5 bg-[#dfe9ff]",
    "lg:col-span-2 justify-between gap-5 bg-foreground text-white",
  ],
  pass: "col-span-2 lg:col-span-1",
  dark: new Set([0, 5]),
};

const IGCSE_LIBRARY: Library = {
  heading: "IGCSE mock papers and practice tests",
  intro:
    "Mock papers by syllabus code, auto-marked practice tests and a revision planner, written by the tutors who teach these papers.",
  covers: ["Cambridge IGCSE", "0580", "Extended"],
  tiles: [
    {
      programme: "Cambridge IGCSE",
      title: "Maths mock papers",
      desc: "A 0580 Paper 2 mock, Extended and non-calculator, with a worked solution for every part.",
      href: "/resources/igcse-maths-0580-paper-2-mock/",
      art: (
        <PaperStack
          behind={["0580 · Paper 2", "0580 · Paper 2"]}
          board="Cambridge IGCSE mock"
          level="0580"
          subject="Mathematics"
          paper="Paper 2 · Extended"
          time="1 hour"
          marks="50 marks"
        />
      ),
    },
    { programme: "Cambridge IGCSE", ...AUTO_MARKING },
    {
      programme: "Grade 9 · Grade 10",
      title: "Revision planners",
      desc: "A week-by-week plan to your first exam, for the May/June or October/November series.",
      art: <Countdown />,
      href: "/resources/ib-igcse-revision-planner/",
    },
  ],
  // Only live products, so three tiles. Laptop: the mock fills two rows on the left, the other two
  // stack on the right, the pass runs full width below. Wide: the pass sits beside the planner.
  slots: [
    "col-span-2 lg:row-span-2 gap-5 sm:gap-7 pb-0 sm:pb-0 bg-primary bg-[radial-gradient(90%_60%_at_100%_0%,rgba(255,255,255,0.16),transparent_70%)] text-white",
    "col-span-2 min-[90rem]:col-span-4 justify-between gap-5 border border-border bg-card",
    "col-span-2 justify-between gap-5 bg-foreground text-white",
  ],
  pass: "col-span-2 lg:col-span-4 min-[90rem]:col-span-2",
  dark: new Set([0, 2]),
};

/** IGCSE-only pages get the IGCSE library; pages naming IB (or both) get the mixed one. "IB Gram" is the brand, not the programme. */
export function isIgcseOnly(topic: string): boolean {
  return /igcse/i.test(topic) && !/\bIB\b(?! ?Gram)/i.test(topic);
}

/** The Resources shelf, shown directly under the hero. Pass the page's H1 as `topic`. */
export function ResourcesGrid({ topic = "" }: { topic?: string }) {
  const { heading, intro, covers, tiles, slots, pass, dark } = isIgcseOnly(topic) ? IGCSE_LIBRARY : IB_LIBRARY;

  return (
    // data-nosnippet: the same copy sits on thousands of pages, so keep it out of their search snippets.
    <section className="relative bg-background py-9 md:py-16" id="resources" aria-labelledby="resources-heading" data-nosnippet>
      <div className="mk-container">
        <p className="inline-flex items-center gap-2 rounded-full bg-secondary px-3.5 py-1.5 text-[12px] font-bold text-secondary-foreground">
          <span className="size-1.5 rounded-full bg-secondary-foreground" aria-hidden />
          New: Resources are live
        </p>
        <h2 id="resources-heading" className="mt-4 text-[clamp(2rem,1.1rem+2.9vw,3.5rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-balance">
          {heading}
        </h2>
        <div className="mt-4 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between lg:gap-12">
          <p className="mk-intro max-w-3xl">{intro}</p>
          <ul className="hidden shrink-0 flex-wrap sm:flex gap-2 text-[13px] font-semibold" aria-label="Programmes covered">
            {covers.map((name) => (
              <li key={name} className="rounded-lg border border-primary/20 bg-card px-3 py-1.5 text-primary">{name}</li>
            ))}
          </ul>
        </div>

        <ul className="no-accent-cycle mt-6 grid grid-cols-2 gap-3 md:mt-8 md:gap-4 lg:auto-rows-[minmax(15.5rem,auto)] lg:grid-cols-4 min-[90rem]:grid-cols-6">
          {tiles.map((tile, i) => (
            <li
              key={tile.title}
              className={`relative flex flex-col overflow-hidden rounded-[1.25rem] p-4 transition-transform duration-200 hover:-translate-y-0.5 sm:p-6 ${slots[i]}`}
            >
              <div>
                <p className={`text-[12px] font-semibold ${dark.has(i) ? "text-white/75" : "text-primary"}`}>{tile.programme}</p>
                <h3 className={`mt-1 font-bold leading-tight tracking-[-0.015em] text-balance ${i === 0 ? "text-2xl sm:text-[2rem]" : "text-[17px] sm:text-xl"}`}>
                  {/* The whole tile is the link; the title names it for screen readers. */}
                  <Link href={tile.href} prefetch={false} className="after:absolute after:inset-0 after:rounded-[1.25rem] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-primary">
                    {tile.title}
                  </Link>
                </h3>
                <p className={`mt-2 leading-relaxed text-pretty ${i === 0 ? "max-w-sm text-[15px]" : i === 1 ? "text-[13px]" : "hidden text-[13px] sm:block"} ${dark.has(i) ? "text-white/80" : "text-muted-foreground"}`}>
                  {tile.desc}
                </p>
              </div>
              {tile.art}
            </li>
          ))}
          <li className={`flex flex-col justify-between gap-5 rounded-[1.25rem] bg-secondary p-4 text-secondary-foreground sm:p-6 ${pass}`}>
            <div>
              <h3 className="text-xl font-bold leading-tight tracking-[-0.015em]">Everything, one payment</h3>
              <p className="mt-2 text-[13px] font-medium leading-relaxed">
                The All-Access Pass opens every resource for 12 months, including each new one as it lands.
              </p>
            </div>
            <Link
              href="/resources/all-access-pass/"
              prefetch={false}
              className="group inline-flex h-11 items-center justify-center gap-2 self-start whitespace-nowrap rounded-xl bg-foreground px-4 text-sm font-bold text-white transition-colors hover:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
            >
              See the pass
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        </ul>
      </div>
    </section>
  );
}

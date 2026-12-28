import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Check, Users, X } from "lucide-react";

import { DpDrawing } from "@/components/resources/DpDrawing";
import { SubjectMark } from "@/components/resources/SubjectMark";

/**
 * Resources under the hero, on the homepage and thousands of tutor pages. The visitor came for a
 * tutor, so it says one thing (practice that marks itself), shows it on the public example, and
 * opens the shop at the right place: DP Maths, MYP or two children. No hooks (a client page renders
 * it too) and no prices: those live in the shop, in the buyer's currency.
 */

/** Rounded down from the live counts of 27 Dec 2026, so each stays true as questions are added. */
const TOTAL = "26,000+";

const DP = [
  { href: "/resources/dp-maths-aa-hl/", code: "AA", name: "IB Maths AA (SL + HL)", line: "Analysis and Approaches · 6,800+ questions" },
  { href: "/resources/dp-maths-ai-hl/", code: "AI", name: "IB Maths AI (SL + HL)", line: "Applications and Interpretation · 7,100+ questions" },
];

const MYP_PACK = { href: "/resources/myp-complete-4-5/", name: "All four subjects in one pack", line: "Extended Maths, Biology, Chemistry and Physics · 12,000+ questions" };

const MYP = [
  { href: "/resources/myp-extended-maths-4-5/", name: "Extended Maths", subject: "Mathematics" },
  { href: "/resources/myp-standard-maths-4-5/", name: "Standard Maths", subject: "Mathematics" },
  { href: "/resources/myp-biology-4-5/", name: "Biology", subject: "Biology" },
  { href: "/resources/myp-chemistry-4-5/", name: "Chemistry", subject: "Chemistry" },
  { href: "/resources/myp-physics-4-5/", name: "Physics", subject: "Physics" },
  { href: "/resources/myp-sciences-4-5/", name: "All three sciences", subject: null },
];

/** IGCSE-only pages get no shelf (no IGCSE course is on sale yet); pages naming IB (or both) get the IB one. "IB Gram" is the brand, not the programme. */
export function isIgcseOnly(topic: string): boolean {
  return /igcse/i.test(topic) && !/\bIB\b(?! ?Gram)/i.test(topic);
}

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/** The public example, marked the way the shop's own "Try the marker" marks it: one root given, one mark lost. */
function MarkedExample() {
  const lines = [
    { text: "Factorises: (x − 2)(x − 3) = 0", code: "M1", ok: true },
    { text: "x = 2", code: "A1", ok: true },
    { text: "x = 3", code: "A0", ok: false },
  ];
  return (
    <figure className="w-full max-w-md rounded-[1.1rem] bg-white p-4 text-[#0b1530] sm:p-5" aria-label="Example of a marked question">
      <figcaption className="flex items-center justify-between text-[13px] font-semibold text-[#4a5878]">
        <span>Example question</span>
        <span>[3 marks]</span>
      </figcaption>
      <p className="mt-2 text-[17px] font-semibold">
        Solve{" "}
        <span className="text-[19px] font-normal" style={{ fontFamily: '"Cambria Math", "Times New Roman", Times, serif' }}>
          <i>x</i>² − 5<i>x</i> + 6 = 0
        </span>
      </p>
      <p className="mt-3 rounded-lg border border-[#c9d3e2] bg-[#f7f9fc] px-3 py-2 text-[15px] font-semibold">
        <span className="font-medium text-[#4a5878]">Student types: </span>x = 2
      </p>
      <ul className="mt-3 divide-y divide-[#dde4ef] text-[14px] font-medium">
        {lines.map((line) => (
          <li key={line.text} className="flex items-center justify-between gap-3 py-2">
            <span>{line.text}</span>
            <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-bold ${line.ok ? "bg-[#e6f6ec] text-[#14683a]" : "bg-[#fdecec] text-[#a61b1b]"}`}>
              {line.ok ? <Check aria-hidden className="size-3" /> : <X aria-hidden className="size-3" />}
              {line.code}
              <span className="sr-only">{line.ok ? " awarded" : " not awarded"}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1 flex items-center justify-between border-t border-[#dde4ef] pt-3 text-[14px] font-semibold">
        <span className="text-[#4a5878]">One mark lost, and why</span>
        <span className="text-[18px] font-extrabold tabular-nums">2 / 3</span>
      </p>
    </figure>
  );
}

/** One course or pack: the whole row is the link. */
function Row({ href, name, line, mark }: { href: string; name: string; line: string; mark: ReactNode }) {
  return (
    <li>
      <Link href={href} prefetch={false} className={`group flex min-w-0 items-center gap-4 px-5 py-4 transition-colors hover:bg-accent/60 sm:px-6 ${FOCUS} focus-visible:-outline-offset-2`}>
        {mark}
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] font-bold leading-snug text-foreground">{name}</span>
          <span className="mt-0.5 block text-[14px] font-medium leading-snug text-muted-foreground">{line}</span>
        </span>
        <ArrowRight aria-hidden className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

function Panel({ title, line, children, more }: { title: string; line: string; children: ReactNode; more: { href: string; label: string } }) {
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-[1.25rem] border border-border bg-card">
      <div className="px-5 pb-4 pt-5 sm:px-6 sm:pt-6">
        <h3 className="text-[1.35rem] font-extrabold leading-tight tracking-[-0.025em] text-foreground sm:text-[1.5rem]">{title}</h3>
        <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{line}</p>
      </div>
      {children}
      <Link
        href={more.href}
        prefetch={false}
        className={`group mt-auto flex items-center justify-between gap-3 border-t border-border bg-background px-5 py-3.5 text-[14px] font-bold text-primary hover:underline sm:px-6 ${FOCUS} focus-visible:-outline-offset-2`}
      >
        {more.label}
        <ArrowRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
      </Link>
    </article>
  );
}

/** Pass the page's H1 as `topic`. */
export function ResourcesGrid({ topic = "" }: { topic?: string }) {
  if (isIgcseOnly(topic)) return null;

  return (
    // data-nosnippet: the same copy sits on thousands of pages, so keep it out of their search snippets.
    <section className="bg-background py-9 md:py-16" id="resources" aria-labelledby="resources-heading" data-nosnippet>
      <div className="no-accent-cycle mk-container flex flex-col gap-4 md:gap-5">
        <div className="surface-navy flex flex-col gap-8 rounded-[1.5rem] bg-[#1b3a6b] p-5 sm:p-8 lg:flex-row lg:items-center lg:justify-between lg:gap-14 lg:p-12">
          <div className="min-w-0 max-w-2xl">
            <h2 id="resources-heading" className="text-[clamp(1.9rem,1.1rem+2.6vw,3.2rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-white text-balance">
              IB DP Maths and MYP practice that marks itself
            </h2>
            <p className="mt-4 max-w-xl text-[16px] leading-relaxed text-white/85 text-pretty sm:text-[17px]">
              {TOTAL} original questions and timed mock exams, written by the IBGram team, in courses reviewed by IBGram tutors. Your child types an answer, sees each mark won or lost, and gets a worked
              solution for every part.
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/resources/"
                prefetch={false}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#e8780c] px-6 text-[15px] font-extrabold text-[#0b1530] transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                See courses and prices <ArrowRight aria-hidden className="size-4" />
              </Link>
              <Link
                href="/resources/#try"
                prefetch={false}
                className="inline-flex h-12 items-center justify-center rounded-xl border border-white/40 px-6 text-[15px] font-bold text-white transition-colors hover:border-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                Try a question free
              </Link>
            </div>
          </div>
          <MarkedExample />
        </div>

        <div className="no-accent-cycle grid gap-4 md:gap-5 lg:grid-cols-2">
          <Panel title="IB Diploma Maths" line="Timed mocks of Papers 1, 2 and 3. The HL course has all of SL inside it." more={{ href: "/resources/#ib-diploma", label: "SL only, exam passes and the 7-day trial" }}>
            <ul className="divide-y divide-border border-t border-border">
              {DP.map((course) => (
                <Row
                  key={course.href}
                  href={course.href}
                  name={course.name}
                  line={course.line}
                  mark={
                    <span aria-hidden className="surface-navy hidden shrink-0 place-items-center rounded-xl bg-[#1b3a6b] px-2.5 py-2 min-[420px]:grid">
                      <DpDrawing code={course.code} className="h-11 w-24" />
                    </span>
                  }
                />
              ))}
            </ul>
          </Panel>

          <Panel title="MYP 4 and 5" line="Maths and the sciences, practised by criterion, A to D." more={{ href: "/resources/#myp", label: "Exam pass, one year only and smaller packs" }}>
            <ul className="border-y border-border">
              <Row href={MYP_PACK.href} name={MYP_PACK.name} line={MYP_PACK.line} mark={null} />
            </ul>
            <ul className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3" aria-label="MYP subjects">
              {MYP.map((course) => (
                <li key={course.href} className="bg-card">
                  <Link href={course.href} prefetch={false} className={`flex h-full items-center gap-2.5 px-4 py-3 text-[14px] font-bold leading-snug text-foreground transition-colors hover:bg-accent/60 sm:px-5 ${FOCUS} focus-visible:-outline-offset-2`}>
                    <SubjectMark item={{ subject: course.subject }} className="size-8" />
                    {course.name}
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        <Link
          href="/resources/family-pass/"
          prefetch={false}
          className={`group flex items-center gap-4 rounded-[1.25rem] border border-border bg-card px-5 py-4 transition-colors hover:border-primary/60 sm:px-6 ${FOCUS}`}
        >
          <Users aria-hidden className="size-6 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] font-bold text-foreground">Two children? The Family Pass opens every course</span>
            <span className="mt-0.5 block text-[14px] font-medium text-muted-foreground">12 months, one payment, a login for each child and a parent view of both.</span>
          </span>
          <ArrowRight aria-hidden className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>
    </section>
  );
}

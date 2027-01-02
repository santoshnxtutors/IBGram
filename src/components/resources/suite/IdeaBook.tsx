"use client";

import { ArrowLeft, ArrowRight, Check, Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { type ReactNode, useRef, useState } from "react";

import { type DeepPage as Page, type Level, LEVELS } from "@/lib/resources/deep-pages";

import { button } from "./parts";

// The pictures come with the first deeper page, not with the notes.
const DeepPage = dynamic(() => import("./DeepPage").then((m) => m.DeepPage), {
  loading: () => (
    <p className="flex items-center gap-2 text-[#41506b]">
      <Loader2 aria-hidden className="size-4 animate-spin" /> Opening the page
    </p>
  ),
});

const REST: Partial<Record<Level, [string, string]>> = {
  simple: ["You have the idea.", "Stop here, or go deeper."],
  full: ["You can use it now.", "Go deeper to see why."],
};

/**
 * One idea, page by page, in the box of the three ways. The first page is that box as it always was (`children`);
 * the next ones go deeper. `level` says where the path rests; the student can always go on.
 */
export function IdeaBook({ pages, title, level, children }: { pages: Page[]; title: string; level: Level; children: ReactNode }) {
  const [at, setAt] = useState(0);
  const [back, setBack] = useState(false);
  // A page stays as the student left it: once opened, it is only hidden.
  const [opened, setOpened] = useState<readonly number[]>([0]);
  const box = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);

  const names = ["The idea", ...pages.map((p) => p.name)];
  const last = names.length - 1;
  const rest = pages.reduce((stop, p, i) => (LEVELS.indexOf(p.level) <= LEVELS.indexOf(level) ? i + 1 : stop), 0);
  const resting = at === rest && at < last ? REST[level] : undefined;

  const turnTo = (to: number) => {
    setBack(to < at);
    setAt(to);
    if (!opened.includes(to)) setOpened([...opened, to]);
    const name = strip.current?.children[to] as HTMLElement | undefined;
    // Only the row of names moves to the side, never the page.
    if (strip.current && name) strip.current.scrollLeft = name.offsetLeft - (strip.current.clientWidth - name.offsetWidth) / 2;
    if ((box.current?.getBoundingClientRect().top ?? 0) < 0) box.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  };

  return (
    <section ref={box} aria-label={`Pages of this idea: ${title}`} className="rs-tone-sky @container mt-4 scroll-mt-20 overflow-hidden rounded-2xl">
      <div ref={strip} role="group" aria-label="Pages" className="relative flex gap-1 overflow-x-auto border-b border-[#3892c8]/20 p-2 [scrollbar-width:none]">
        {names.map((name, i) => (
          <button
            key={i}
            type="button"
            aria-current={at === i ? "page" : undefined}
            onClick={() => turnTo(i)}
            className={`flex flex-1 items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1c47a8] ${at === i ? "rs-glass-on font-bold" : `hover:bg-white/50 ${i > rest ? "font-medium text-[#5d6b85]" : "font-semibold text-[#41506b]"}`}`}
          >
            {`${i + 1}. ${name}`}
            {at !== i && opened.includes(i) && <Check aria-label="opened" className="size-3.5 shrink-0 text-[#0f7a6e]" strokeWidth={3} />}
          </button>
        ))}
      </div>
      <div className="px-3.5 pt-4 pb-1 @xl:min-h-[27rem] @xl:px-5 @3xl:px-6 @3xl:pt-5">
        {opened.map((i) => (
          <div key={i} hidden={at !== i} data-back={back || undefined} className="rs-turn">
            {i === 0 ? <div className="[&>section]:mt-0">{children}</div> : <DeepPage page={pages[i - 1]} />}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-3.5 @xl:px-5 @3xl:px-6 @3xl:pb-5">
        <button type="button" className={button.quiet} disabled={at === 0} onClick={() => turnTo(at - 1)}>
          <ArrowLeft aria-hidden className="size-4" /> Back
        </button>
        <p role="status" className="text-center text-sm font-semibold text-[#41506b] @max-2xl:order-first @max-2xl:basis-full">
          {resting ? (
            <>
              <strong className="text-[#0b1530]">{resting[0]}</strong> {resting[1]}
            </>
          ) : (
            `Page ${at + 1} of ${names.length}`
          )}
        </p>
        <button type="button" className={button.primary} onClick={() => turnTo(at === last ? 0 : at + 1)}>
          {at === last ? (
            "Read again"
          ) : (
            <>
              <span>
                {at >= rest ? "Go deeper" : "Next"}
                <span className="@max-2xl:hidden">{`: ${names[at + 1]}`}</span>
              </span>
              <ArrowRight aria-hidden className="size-4" />
            </>
          )}
        </button>
      </div>
    </section>
  );
}

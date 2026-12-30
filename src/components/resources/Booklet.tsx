import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { shelfTitle } from "@/lib/resources/offer";
import { kindLabelOf, type CatalogueItem } from "@/lib/resources/types";
import { cn } from "@/lib/utils";

/**
 * The shop's product picture: each resource as an IBGram booklet on a navy
 * board, its first sheet peeking out with what is actually inside drawn on it
 * (numbered questions and marks for a paper, a ladder for a bank, a week grid
 * for the planner). Drawn, not photographed, so it never goes stale and every
 * card on the shelf shares one look. No hooks: server and client alike.
 */

type Kind = "mock" | "practice" | "bank" | "toolkit" | "planner" | "pass" | "bundle" | string;

const bar = "h-1.5 rounded-full bg-[#dfe5f0]";

function PaperLines({ marks }: { marks: number[] }) {
  return (
    <div className="space-y-2">
      {marks.map((mark, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="font-mono text-[9px] font-bold text-[#1c47a8]">{i + 1}.</span>
          <span className={cn(bar, "flex-1")} style={{ maxWidth: `${92 - i * 14}%` }} />
          <span className="ml-auto font-mono text-[9px] font-semibold text-[#5d6b85]">[{mark}]</span>
        </div>
      ))}
    </div>
  );
}

function Art({ kind }: { kind: Kind }) {
  switch (kind) {
    case "mock":
      return (
        <>
          <p className="mb-2 font-mono text-[8px] font-bold uppercase tracking-[0.14em] text-[#5d6b85]">Section A · No calculator</p>
          <PaperLines marks={[4, 6, 5]} />
        </>
      );
    case "practice":
      return (
        <div className="space-y-2">
          {["x = 5", "x = −8", "y = 2x + 1"].map((answer, i) => (
            <div key={answer} className="flex items-center gap-2">
              <span className="font-mono text-[9px] font-bold text-[#1c47a8]">{i + 1}.</span>
              <span className="rounded border border-[#c9d2e3] px-1.5 py-px font-mono text-[9px] font-semibold text-[#0b1530]">{answer}</span>
              <span aria-hidden className={cn("ml-auto text-[12px] font-black leading-none", i === 1 ? "text-[#5d6b85]" : "text-[#e8780c]")}>
                {i === 1 ? "✗" : "✓"}
              </span>
            </div>
          ))}
        </div>
      );
    case "bank":
      return (
        <div className="flex h-full flex-col-reverse gap-1.5">
          {[0, 1, 2, 3, 4].map((rung) => (
            <div key={rung} className="flex items-center gap-2">
              <span className="w-4 font-mono text-[8px] font-bold text-[#5d6b85]">L{rung + 1}</span>
              <span
                className={cn("h-2 rounded-sm", rung < 3 ? "bg-[#1b3a6b]" : "border border-[#c9d2e3] bg-white")}
                style={{ width: `${34 + rung * 15}%` }}
              />
            </div>
          ))}
        </div>
      );
    case "toolkit":
      return (
        <>
          <div className="flex gap-1.5">
            {["A", "B", "C", "D", "E"].map((criterion, i) => (
              <span
                key={criterion}
                className={cn(
                  "grid size-6 place-items-center rounded font-mono text-[10px] font-bold",
                  i < 3 ? "bg-[#1b3a6b] text-white" : "border border-[#c9d2e3] text-[#0b1530]",
                )}
              >
                {criterion}
              </span>
            ))}
          </div>
          <div className="mt-2.5 space-y-1.5">
            <span className={cn(bar, "block w-[88%]")} />
            <span className={cn(bar, "block w-[64%]")} />
          </div>
        </>
      );
    case "planner":
      return (
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 21 }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-3 rounded-[3px]",
                i === 10 ? "bg-[#e8780c]" : i < 10 ? "bg-[#1b3a6b]" : "border border-[#c9d2e3] bg-white",
              )}
            />
          ))}
        </div>
      );
    default:
      return <PaperLines marks={[4, 6]} />;
  }
}

function Sheet({ kind, className }: { kind: Kind; className?: string }) {
  return (
    <div className={cn("rs-sheet absolute inset-x-5 top-11 -bottom-3 rounded-t-lg bg-white shadow-[0_-10px_30px_-12px_rgba(0,0,0,0.45)]", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-[#e3e8f2] px-3 py-1.5">
        {/* eslint-disable-next-line @next/next/no-img-element -- a 10 kB mark repeated on every card; plain img keeps the shelf light */}
        <img src="/images/ibgram-mark.png" alt="" width={44} height={25} className="h-3.75 w-auto" />
        <span className="font-mono text-[8px] font-semibold text-[#5d6b85]">ibgram.com</span>
      </div>
      <div className="px-3 pt-2.5">
        <Art kind={kind} />
      </div>
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.75 rounded-t-lg bg-[#e8780c]" />
    </div>
  );
}

export function Booklet({
  kind,
  code,
  kindLabel,
  className,
}: {
  kind: Kind;
  /** Top left of the board and on the sheet: "AA SL · P1", "0580 · P2". */
  code: string;
  kindLabel: string;
  className?: string;
}) {
  return (
    <div aria-hidden className={cn("rs-booklet rs-glass-band relative h-40 overflow-hidden", className)}>
      <div className="flex items-center justify-between gap-3 px-5 pt-3.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em]">
        <span className="truncate text-[#14397f]">{code}</span>
        <span className="shrink-0 text-[#41506b]">{kindLabel}</span>
      </div>
      {kind === "pass" || kind === "bundle" ? (
        // Everything in one: a small sheet for each kind of resource, laid out like a desk.
        <div className="absolute inset-x-5 top-11 bottom-5 grid grid-cols-3 grid-rows-2 gap-2.5">
          {(["mock", "practice", "bank", "toolkit", "planner", "mock"] as const).map((art, i) => (
            <div
              key={i}
              className="rs-mini relative overflow-hidden rounded-md bg-white px-2 pt-2.5 shadow-[0_10px_24px_-14px_rgba(0,0,0,0.6)]"
              style={{ rotate: `${[-2, 1.5, -1, 2, -1.5, 1][i]}deg` }}
            >
              <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-[#e8780c]" />
              <div className="origin-top-left scale-[0.82]">
                <Art kind={art} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Sheet kind={kind} />
      )}
    </div>
  );
}

export type CardData = {
  slug: string;
  kind: string;
  kindLabel: string;
  programme: string;
  code: string | null;
  title: string;
  summary: string;
  meta: string[];
};

/** Up to three counts for a card: "1 h 30", "80 marks", "9 questions". */
export function cardMeta(item: CatalogueItem): string[] {
  const d = item.details;
  const out: string[] = [];
  if (d.minutes) out.push(d.minutes >= 60 && d.minutes % 30 === 0 ? `${d.minutes / 60} h`.replace(".5 h", " h 30") : `${d.minutes} min`);
  if (d.marks) out.push(`${d.marks} marks`);
  if (item.questionCount) out.push(`${item.questionCount} questions`);
  if (d.calculator === false) out.push("No calculator");
  if (!out.length && d.outline?.length) out.push(`${d.outline.length} sections`);
  return out.slice(0, 3);
}

export function toCard(item: CatalogueItem): CardData {
  return {
    slug: item.slug,
    kind: item.kind,
    kindLabel: kindLabelOf(item),
    programme: item.programme,
    code: item.code,
    title: shelfTitle(item),
    summary: item.summary,
    meta: cardMeta(item),
  };
}

/** One resource on a shelf: booklet, programme, title, one line, counts, price. The same order on every card. */
export function ResourceCard({ item, price, className }: { item: CardData; price: ReactNode; className?: string }) {
  const [head, ...rest] = item.title.split(":");
  return (
    <Link
      href={`/resources/${item.slug}/`}
      className={cn(
        "group flex h-full flex-col overflow-hidden rounded-[1.25rem] border border-border bg-card transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-[0_24px_48px_-28px_rgba(15,35,80,0.55)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        className,
      )}
    >
      <Booklet kind={item.kind} code={item.code ?? item.programme} kindLabel={item.kindLabel} />
      <div className="flex-1 px-5 pb-5 pt-4">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{item.programme}</p>
        <h3 className="mt-1.5 text-[1.2rem] font-extrabold leading-snug tracking-[-0.02em] text-foreground text-balance">
          {head}
          {rest.length > 0 && <span className="sr-only">: {rest.join(":")}</span>}
        </h3>
        <p className="mt-2 line-clamp-2 text-[14px] leading-relaxed text-muted-foreground">{item.summary}</p>
        {item.meta.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-1.5">
            {item.meta.map((fact) => (
              <li key={fact} className="rounded-md bg-background px-2 py-1 font-mono text-[11px] font-semibold text-foreground/80">
                {fact}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mx-5 flex items-center justify-between gap-3 border-t border-border py-4">
        {price}
        <span className="inline-flex items-center gap-1 text-[13px] font-bold text-foreground">
          See inside
          <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </div>
    </Link>
  );
}

import Link from "next/link";
import { Check, ChevronDown } from "lucide-react";

import type { PriceView } from "@/lib/resources/money";
import { accessSpan, choiceName } from "@/lib/resources/offer";
import type { CatalogueItem } from "@/lib/resources/types";

import { PriceTag } from "./Catalogue";

/**
 * The ways to take one course, on each of its pages: DP Maths as Full course
 * SL + HL, SL only, the exam pass and the 7-day trial; an MYP course as both
 * years first, single years behind "Other options". The page in view is
 * marked; every other row links to its own page, where it is bought. Rows
 * come from `choicesOf` / `yearOptionsOf`, so drafts and passes past their
 * date never show. Server-rendered: every option is in the HTML.
 */

/** `badge`: a highlighted row's tag ("Most complete", "Recommended"). */
export type ChoiceRow = { item: CatalogueItem; name: string; sub: string; badge?: string };

const span = accessSpan;

/** One line under each DP choice. `trialDays`: the window a trial's price counts towards the full course. */
export function dpChoiceRows(items: CatalogueItem[], trialDays: number | null): ChoiceRow[] {
  return items.map((item) => {
    const option = item.details.choice?.option;
    const sub =
      option === "full"
        ? `${span(item)} · every SL and HL topic, Paper 3 included`
        : option === "sl"
          ? `${span(item)} · upgrade to HL later for the difference`
          : option === "exam"
            ? `HL and SL ${span(item)}, through the May exams`
            : option === "exam-sl"
              ? `SL ${span(item)}, through the May exams`
              : option === "trial"
                ? `7 days of HL and SL · credited in full if you buy within ${trialDays ?? 30} days`
                : span(item);
    return { item, name: choiceName(item) || item.title.split(":")[0], sub, badge: option === "full" ? "Most complete" : undefined };
  });
}

const yearsName = (item: CatalogueItem) => {
  const years = [...(item.details.years ?? [])].sort();
  return years.length >= 2 ? `Both years: MYP ${years.join(" and ")}` : `MYP ${years[0]} only`;
};

export function mypYearRows(both: CatalogueItem | null, others: CatalogueItem[]): { lead: ChoiceRow | null; rest: ChoiceRow[] } {
  return {
    lead: both ? { item: both, name: yearsName(both), sub: `${span(both)} · MYP 4 and MYP 5 in one purchase`, badge: "Recommended" } : null,
    rest: others.map((item) => ({ item, name: yearsName(item), sub: span(item) })),
  };
}

function Row({ row, current, prices }: { row: ChoiceRow; current: string; prices: Record<string, Record<string, PriceView>> }) {
  const here = row.item.slug === current;
  const body = (
    <>
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-[14px] font-extrabold text-foreground">
          {here ? <Check aria-hidden className="size-4 shrink-0 text-primary" /> : null}
          {row.name}
          {row.badge ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-primary">{row.badge}</span> : null}
        </span>
        <span className="mt-0.5 block text-[12.5px] font-medium leading-snug text-muted-foreground">{row.sub}</span>
      </span>
      <span className="shrink-0 text-right">
        <PriceTag prices={prices[row.item.slug] ?? {}} usd="below" className="block text-[15px] font-extrabold tabular-nums text-foreground" />
        <span className="text-[11.5px] font-bold text-primary">{here ? "This page" : "See it"}</span>
      </span>
    </>
  );
  const cls = `flex items-center justify-between gap-4 rounded-xl border px-4 py-3 transition-colors ${
    here ? "border-primary bg-primary/5" : row.badge ? "border-primary/40 bg-card hover:border-primary" : "border-border bg-card hover:border-foreground/30"
  }`;
  return here ? (
    <div className={cls} aria-current="page">
      {body}
    </div>
  ) : (
    <Link href={`/resources/${row.item.slug}/`} className={cls}>
      {body}
    </Link>
  );
}

export function Choices({
  title,
  rows,
  more = [],
  moreLabel = "Other options",
  current,
  prices,
}: {
  title: string;
  rows: ChoiceRow[];
  /** Behind a disclosure, under the rows. */
  more?: ChoiceRow[];
  moreLabel?: string;
  current: string;
  prices: Record<string, Record<string, PriceView>>;
}) {
  if (rows.length + more.length < 2) return null;
  return (
    <section aria-label={title} className="mb-3 rounded-[1.25rem] border border-border bg-background p-4 sm:p-5">
      <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{title}</p>
      <ul className="mt-3 space-y-2">
        {rows.map((row) => (
          <li key={row.item.slug}>
            <Row row={row} current={current} prices={prices} />
          </li>
        ))}
      </ul>
      {more.length > 0 && (
        <details className="group mt-2" open={more.some((row) => row.item.slug === current)}>
          <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 text-[13px] font-bold text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
            {moreLabel}
          </summary>
          <ul className="mt-1 space-y-2">
            {more.map((row) => (
              <li key={row.item.slug}>
                <Row row={row} current={current} prices={prices} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

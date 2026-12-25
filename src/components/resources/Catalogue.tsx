"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, Check } from "lucide-react";

import { usdReference, type PriceView } from "@/lib/resources/money";

import { Booklet, ResourceCard, type CardData } from "./Booklet";
import { useBuyerCurrency } from "./BuyCard";

/**
 * The shelf on /resources/: every course on sale as a booklet card,
 * filterable by programme (each DP course once, MYP courses for both years in
 * front, single years behind "Other options"), then the Family Pass. Every
 * card is in the HTML from the server; the filter and the disclosure only
 * hide, so search engines see the whole catalogue.
 */

export type ShelfItem = CardData;

const FILTERS = [
  { key: "all", label: "Everything", match: () => true },
  { key: "dp", label: "IB Diploma", match: (p: string) => p.includes("IB") && !p.includes("MYP") },
  { key: "myp", label: "MYP", match: (p: string) => p.includes("MYP") },
  { key: "igcse", label: "IGCSE", match: (p: string) => p.includes("IGCSE") },
] as const;

/**
 * A price in the buyer's currency; while a launch price runs, the set price
 * struck through before it. In any currency but dollars, the dollar price
 * follows, small: "₹11,000 · US$119" (`usd="below"`: on its own line, for a
 * narrow column).
 */
export function PriceTag({ prices, className, usd: place = "inline" }: { prices: Record<string, PriceView>; className?: string; usd?: "inline" | "below" }) {
  const [currency] = useBuyerCurrency(Object.keys(prices));
  const price = prices[currency] ?? prices.USD ?? prices.INR;
  if (!price) return <span className={className} />;
  const usd = usdReference(price);
  return (
    <span className={className} title={price.note}>
      {price.was ? (
        <s className="mr-1.5 text-[0.8em] font-semibold text-muted-foreground" aria-label={`Full price ${price.was.label}`}>
          {price.was.label}
        </s>
      ) : null}
      {price.label}
      {usd ? (
        place === "below" ? (
          <span className="block text-[0.72em] font-semibold leading-tight text-muted-foreground">{usd.label}</span>
        ) : (
          <span className="ml-1 whitespace-nowrap text-[0.62em] font-semibold tracking-normal text-muted-foreground">· {usd.label}</span>
        )
      ) : null}
    </span>
  );
}

/** The Family Pass: every DP and MYP course for two children, one payment. Bought on its own page (the Family plan). */
function FamilyCard({ pass, items, access, prices }: { pass: ShelfItem; items: ShelfItem[]; access: string; prices: Record<string, Record<string, PriceView>> }) {
  const own = prices[pass.slug] ?? {};
  const [currency] = useBuyerCurrency(Object.keys(own));
  const price = own[currency] ?? own.USD;
  const usd = usdReference(price);

  return (
    <Link
      href={`/resources/${pass.slug}/`}
      className="group grid overflow-hidden rounded-[1.25rem] bg-[#0f2350] text-white transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_28px_56px_-30px_rgba(15,35,80,0.8)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]"
    >
      <Booklet kind="pass" code="Family" kindLabel="2 children" className="h-48 md:h-full md:min-h-64" />
      <div className="flex flex-col gap-5 p-6 sm:p-8">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-white/60">Family Pass · {access}</p>
          <h3 className="mt-2 text-[clamp(1.5rem,1.1rem+1.2vw,2rem)] font-extrabold leading-[1.1] tracking-[-0.03em] text-balance">
            Every DP and MYP course, for two children
          </h3>
          <p className="mt-2 text-[14px] font-medium text-white/75">One payment, a login each, and a parent view of how both are doing.</p>
        </div>
        <ul className="grid gap-x-6 gap-y-2 text-[14px] font-medium text-white/85 sm:grid-cols-2">
          {items.map((item) => (
            <li key={item.slug} className="flex min-w-0 gap-2">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-[#f7a035]" />
              <span>{item.title.split(":")[0].replace(/\s*\(.*\)$/, "")}</span>
            </li>
          ))}
        </ul>
        <div className="mt-auto flex flex-wrap items-end justify-between gap-4 border-t border-white/15 pt-5">
          <div>
            {price?.was ? (
              <p className="text-[13px] font-semibold text-white/65">
                <s className="decoration-white/50">{price.was.label}</s> {price.note}
              </p>
            ) : null}
            <p className="mt-0.5 text-[2.2rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{price?.label ?? ""}</p>
            {usd ? <p className="mt-1.5 text-[13px] font-semibold text-white/65">{usd.label} · same price worldwide</p> : null}
          </div>
          <span className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-5 text-[14px] font-extrabold text-[#0f2350] transition-colors group-hover:bg-[#eaf1ff]">
            See the Family Pass <ArrowRight aria-hidden className="size-4" />
          </span>
        </div>
      </div>
    </Link>
  );
}

export function Catalogue({
  items,
  others = [],
  pass,
  passItems = [],
  passAccess = "1 year",
  prices,
}: {
  items: ShelfItem[];
  /** Single-year MYP options: behind "Other options", under the shelf. */
  others?: ShelfItem[];
  /** The Family Pass, and the courses it lists. */
  pass?: ShelfItem | null;
  passItems?: ShelfItem[];
  /** "1 year": how long the Family Pass lasts. */
  passAccess?: string;
  prices: Record<string, Record<string, PriceView>>;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const active = FILTERS.find((f) => f.key === filter) ?? FILTERS[0];
  const shown = useMemo(() => items.filter((item) => active.match(item.programme)), [items, active]);
  const othersShown = useMemo(() => others.filter((item) => active.match(item.programme)), [others, active]);

  return (
    <div>
      <div role="group" aria-label="Filter by programme" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const count = items.filter((item) => f.match(item.programme)).length + others.filter((item) => f.match(item.programme)).length;
          const on = f.key === filter;
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={on}
              onClick={() => setFilter(f.key)}
              className={`inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border px-4 text-[13px] font-bold transition-colors ${
                on ? "border-foreground bg-foreground text-background" : "border-border bg-card text-foreground hover:border-foreground/40"
              }`}
            >
              {f.label}
              <span className={`font-mono text-[11px] ${on ? "text-background/70" : "text-muted-foreground"}`}>{count}</span>
            </button>
          );
        })}
      </div>

      <ul className="no-accent-cycle mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <li key={item.slug} hidden={!shown.includes(item)} className="min-w-0">
            <ResourceCard
              item={item}
              price={<PriceTag prices={prices[item.slug] ?? {}} className="text-xl font-extrabold tabular-nums tracking-[-0.02em] text-foreground" />}
            />
          </li>
        ))}
      </ul>

      {others.length > 0 && (
        <details className="mt-4 rounded-[1.25rem] border border-border bg-card p-4 sm:p-5" hidden={othersShown.length === 0}>
          <summary className="cursor-pointer text-[14px] font-bold text-foreground">Other options: one MYP year at a time ({others.length})</summary>
          <ul className="no-accent-cycle mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {others.map((item) => (
              <li key={item.slug} hidden={!othersShown.includes(item)} className="min-w-0">
                <ResourceCard
                  item={item}
                  price={<PriceTag prices={prices[item.slug] ?? {}} className="text-xl font-extrabold tabular-nums tracking-[-0.02em] text-foreground" />}
                />
              </li>
            ))}
          </ul>
        </details>
      )}

      {pass && (
        <div className="mt-4">
          <FamilyCard pass={pass} items={passItems} access={passAccess} prices={prices} />
        </div>
      )}
    </div>
  );
}

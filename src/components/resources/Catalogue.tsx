"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, Check } from "lucide-react";

import { priceLabel, type PriceView } from "@/lib/resources/money";

import { Booklet, ResourceCard, type CardData } from "./Booklet";
import { useBuyerCurrency } from "./BuyCard";

/**
 * The shelf on /resources/: every published resource as a booklet card,
 * filterable by programme, then the all-access pass priced against the sum of
 * the singles in the buyer's own currency. Every card is in the HTML from the
 * server; the filter only hides, so search engines see the whole catalogue.
 */

export type ShelfItem = CardData;

const FILTERS = [
  { key: "all", label: "Everything", match: () => true },
  { key: "dp", label: "IB Diploma", match: (p: string) => p.includes("IB") && !p.includes("MYP") },
  { key: "myp", label: "MYP", match: (p: string) => p.includes("MYP") },
  { key: "igcse", label: "IGCSE", match: (p: string) => p.includes("IGCSE") },
] as const;

export function PriceTag({ prices, className }: { prices: Record<string, PriceView>; className?: string }) {
  const [currency] = useBuyerCurrency(Object.keys(prices));
  const price = prices[currency] ?? prices.USD ?? prices.INR;
  return <span className={className}>{price ? price.label : ""}</span>;
}

function PassCard({
  pass,
  items,
  worthSlugs,
  prices,
}: {
  pass: ShelfItem;
  items: ShelfItem[];
  worthSlugs: string[];
  prices: Record<string, Record<string, PriceView>>;
}) {
  const own = prices[pass.slug] ?? {};
  const [currency] = useBuyerCurrency(Object.keys(own));
  const price = own[currency] ?? own.USD;
  const singles = worthSlugs.map((slug) => prices[slug]?.[price?.currency ?? ""]?.amount).filter((n): n is number => typeof n === "number");
  const worth = price && worthSlugs.length > 0 && singles.length === worthSlugs.length ? Math.round(singles.reduce((sum, n) => sum + n, 0) * 100) / 100 : null;
  const save = price && worth && worth > price.amount ? Math.round((worth - price.amount) * 100) / 100 : null;

  return (
    <Link
      href={`/resources/${pass.slug}/`}
      className="group grid overflow-hidden rounded-[1.25rem] bg-[#0f2350] text-white transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_28px_56px_-30px_rgba(15,35,80,0.8)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]"
    >
      <Booklet kind="pass" code="All-access" kindLabel={`${items.length} resources`} className="h-48 md:h-full md:min-h-64" />
      <div className="flex flex-col gap-5 p-6 sm:p-8">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-white/60">All-access pass · 12 months</p>
          <h3 className="mt-2 text-[clamp(1.5rem,1.1rem+1.2vw,2rem)] font-extrabold leading-[1.1] tracking-[-0.03em] text-balance">
            Everything on this shelf, and everything added to it
          </h3>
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
            {worth && save && price ? (
              <p className="text-[13px] font-semibold text-white/65">
                <s className="decoration-white/50">{priceLabel(worth, price.currency)}</s> bought one by one
              </p>
            ) : null}
            <p className="mt-0.5 flex items-baseline gap-3">
              <span className="text-[2.2rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{price?.label ?? ""}</span>
              {save && price ? (
                <span className="rounded-md bg-[#e8780c] px-2 py-1 text-[12px] font-extrabold text-white">
                  Save {priceLabel(save, price.currency)}
                </span>
              ) : null}
            </p>
          </div>
          <span className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-5 text-[14px] font-extrabold text-[#0f2350] transition-colors group-hover:bg-[#eaf1ff]">
            See the pass <ArrowRight aria-hidden className="size-4" />
          </span>
        </div>
      </div>
    </Link>
  );
}

export function Catalogue({
  items,
  pass,
  passItems = [],
  passWorth = [],
  prices,
}: {
  items: ShelfItem[];
  pass?: ShelfItem | null;
  /** What the pass lists (no bundles), and the slugs it is priced against (standsAlone). */
  passItems?: ShelfItem[];
  passWorth?: string[];
  prices: Record<string, Record<string, PriceView>>;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const active = FILTERS.find((f) => f.key === filter) ?? FILTERS[0];
  const shown = useMemo(() => items.filter((item) => active.match(item.programme)), [items, active]);

  return (
    <div>
      <div role="group" aria-label="Filter by programme" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const count = items.filter((item) => f.match(item.programme)).length;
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

      {pass && (
        <div className="mt-4">
          <PassCard pass={pass} items={passItems} worthSlugs={passWorth} prices={prices} />
        </div>
      )}
    </div>
  );
}

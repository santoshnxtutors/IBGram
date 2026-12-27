"use client";

import { usdReference, type PriceView } from "@/lib/resources/money";

import { useBuyerCurrency } from "./BuyCard";

/**
 * A price in the buyer's currency; while a launch price runs, the set price
 * struck through before it. In any currency but dollars, the dollar price
 * follows, small: "₹11,000 · US$119" (`usd="below"`: on its own line, for a
 * narrow column).
 */
export function PriceTag({ prices, className, usd = "inline" }: { prices: Record<string, PriceView>; className?: string; usd?: "inline" | "below" }) {
  const [currency] = useBuyerCurrency(Object.keys(prices));
  return <Price price={prices[currency] ?? prices.USD ?? prices.INR} className={className} usd={usd} />;
}

/** The same price when the page already knows the currency (one picker for many prices). */
export function Price({ price, className, usd: place = "inline" }: { price: PriceView | undefined; className?: string; usd?: "inline" | "below" }) {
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
          <span className="block text-[14px] font-semibold leading-tight text-foreground">{usd.label}</span>
        ) : (
          <span className="ml-1 whitespace-nowrap text-[14px] font-semibold tracking-normal text-foreground">· {usd.label}</span>
        )
      ) : null}
    </span>
  );
}

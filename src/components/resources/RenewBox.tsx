"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import { Loader2, Minus, Plus, RefreshCw } from "lucide-react";

import { SearchSelect } from "@/components/ui/search-select";
import { licenseQuoteAction, startCheckoutAction } from "@/lib/resources/checkout-actions";
import type { PriceView } from "@/lib/resources/money";

import { openCheckout, useBuyerCurrency } from "./BuyCard";
import { Panel, button } from "./suite/parts";

/**
 * Renew a team licence: same plan, any number of logins from those in use up
 * to the plan's limit, priced by the server at today's price. The new year
 * starts from the current end, so renewing early loses nothing.
 */
export function RenewBox({
  licenseId,
  slug,
  plan,
  inUse,
  seats,
  min,
  max,
  until,
  daysLeft,
  newUntil,
  options,
}: {
  licenseId: string;
  slug: string;
  plan: string;
  inUse: number;
  seats: number;
  min: number;
  max: number;
  until: string;
  daysLeft: number;
  newUntil: string;
  options: { value: string; label: string; pinned?: boolean }[];
}) {
  const floor = Math.max(min, inUse);
  const [count, setCount] = useState(Math.min(max, Math.max(floor, seats)));
  const [currency, choose, unpriceable] = useBuyerCurrency(options.map((o) => o.value));
  const [price, setPrice] = useState<PriceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      licenseQuoteAction(slug, plan, count, currency)
        .then((q) => {
          if (!live) return;
          // A local currency with no rate today: back to dollars, as the tutor payment form does.
          if (!q && unpriceable(currency)) return;
          setPrice(q?.price ?? null);
        })
        .catch(() => live && setPrice(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [slug, plan, count, currency, unpriceable]);

  function step(by: number) {
    setCount((n) => Math.min(max, Math.max(floor, n + by)));
    setPrice(null);
  }

  async function renew() {
    if (!price) return;
    setBusy(true);
    setError(null);
    const result = await startCheckoutAction({ slug, currency, expectedMinor: price.minor, seats: count, renew: licenseId }).catch(() => null);
    if (!result) {
      setError("We could not reach our server. Nothing has been charged; try again.");
      return setBusy(false);
    }
    if (!result.ok) {
      if ("repriced" in result && result.repriced) setPrice(result.repriced);
      setError(result.error);
      return setBusy(false);
    }
    openCheckout(result, (message) => {
      if (message) setError(message);
      setBusy(false);
    });
  }

  const urgent = daysLeft <= 30;
  return (
    <Panel className={`p-5 ${urgent ? "ring-2 ring-[#f6871f]" : ""}`}>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[1.05rem] font-extrabold">
            <RefreshCw aria-hidden className="size-4 text-[#1c47a8]" /> Renew this licence
          </h2>
          <p className="mt-1 text-[13.5px] text-[#41506b]">
            {daysLeft < 0
              ? `It ended on ${until}. Renew and every learner's access comes back at once, with their progress kept.`
              : `It ends on ${until}${daysLeft <= 30 ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}. Renew now and the new year runs to ${newUntil}: you lose no days.`}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" aria-label="Fewer logins" onClick={() => step(-1)} disabled={count <= floor} className="grid size-9 place-items-center rounded-lg border border-[#cbd5e3] disabled:opacity-40">
            <Minus aria-hidden className="size-4" />
          </button>
          <span className="w-16 text-center text-[15px] font-extrabold tabular-nums">{count} logins</span>
          <button type="button" aria-label="More logins" onClick={() => step(1)} disabled={count >= max} className="grid size-9 place-items-center rounded-lg border border-[#cbd5e3] disabled:opacity-40">
            <Plus aria-hidden className="size-4" />
          </button>
        </div>
      </div>
      <p className="mt-2 text-[12.5px] text-[#5b6b86]">
        {inUse} in use now{inUse > min ? `, so at least ${floor}` : ""}. Up to {max} on this plan.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <div className="w-52">
          <SearchSelect
            label="Currency to pay in"
            value={currency}
            onChange={(next) => {
              setPrice(null);
              setError(null);
              choose(next);
            }}
            options={options}
            searchPlaceholder="Search currencies"
            className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-[#cbd5e3] bg-white px-3.5 text-left text-sm font-semibold"
          />
        </div>
        <button type="button" onClick={renew} disabled={busy || !price} className={button.glass}>
          {busy || !price ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
          {price ? `Renew ${count} logins for ${price.label}` : "Pricing…"}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">{error}</p>}
    </Panel>
  );
}

"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, LockKeyhole, Send } from "lucide-react";

import { SearchSelect } from "@/components/ui/search-select";
import { confirmPaymentAction, offerAction, quoteAction, startCheckoutAction, type OfferView } from "@/lib/resources/checkout-actions";
import { CURRENCY_STORAGE_KEY, priceLabel, usdReference, type PriceView } from "@/lib/resources/money";
import { currencyForCountry } from "@/lib/payment-options";
import { useDetectedCountry } from "@/lib/use-detected-country";

/**
 * The one way to buy a resource: price in the buyer's currency, Buy, Razorpay
 * Checkout, confirmed on the server, straight into the workspace.
 *
 * The currency starts as the one the buyer chose last time, else USD, and the
 * picker is always there. Prices for the
 * common currencies arrive with the page; any other is priced by the server
 * on demand. The figure shown is the figure charged: the server refuses to
 * open Checkout at any other amount.
 *
 * A signed-in buyer's own offer comes from the server too (`offerAction`):
 * each credit (an SL or Standard course held, a paid trial) as its own line,
 * what they pay, and whether they may buy (a second trial, an exam pass past
 * its date). A launch price shows with the set price struck through.
 */

type RazorpayResponse = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type RazorpayCheckout = new (options: Record<string, unknown>) => {
  open: () => void;
  on: (event: string, handler: (response: { error?: { description?: string } }) => void) => void;
};

type Confirm = (input: { orderId: string; paymentId: string; signature: string }) => Promise<{ ok: true; href: string } | { ok: false; error: string }>;

/** Razorpay Checkout for an order the server opened; confirmed on the server (the buyer's own action unless told otherwise), then on to where it says. */
export function openCheckout(
  result: { keyId: string; orderId: string; amount: number; currency: string; title: string; prefill: unknown; config: unknown },
  stop: (error: string | null) => void,
  confirm: Confirm = confirmPaymentAction,
) {
  const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
  if (!Razorpay) return stop("The payment window is still loading. Press Buy again in a moment.");
  const checkout = new Razorpay({
    key: result.keyId,
    order_id: result.orderId,
    amount: result.amount,
    currency: result.currency,
    name: "IB Gram",
    description: result.title,
    image: "/images/logo.png",
    prefill: result.prefill,
    ...(result.config ? { config: result.config } : {}),
    theme: { color: "#1c47a8" },
    handler: async (response: RazorpayResponse) => {
      const done = await confirm({
        orderId: response.razorpay_order_id,
        paymentId: response.razorpay_payment_id,
        signature: response.razorpay_signature,
      }).catch(() => null);
      if (done?.ok) window.location.href = done.href;
      else stop(done && !done.ok ? done.error : "Payment received. It unlocks within minutes; check My Resources.");
    },
    modal: { ondismiss: () => stop(null) },
  });
  checkout.on("payment.failed", (response) => {
    stop(response?.error?.description ?? "The payment did not go through. Nothing was charged; try again.");
  });
  checkout.open();
}

/**
 * The currency a price starts in, chosen the way IB Gram's tutor payment form
 * chooses it: the buyer's own earlier pick first; else the currency of the
 * country the site detected (or they chose in the header), when we can charge
 * in it; else US dollars. The picker can always change it.
 *
 * `unpriceable(code)` is for a quote that failed: a currency picked FOR the
 * buyer quietly falls back to dollars (true); one they picked themselves stays,
 * and the caller says so (false).
 */
export function useBuyerCurrency(available: string[], fallback = "USD") {
  const [currency, setCurrency] = useState(fallback);
  // Whether the current currency was picked FOR the buyer, and which it is: refs, so `unpriceable` stays one stable function.
  const auto = useRef<string | null>(null);
  const detected = useDetectedCountry();
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(CURRENCY_STORAGE_KEY);
    } catch {
      saved = null;
    }
    const own = saved && available.includes(saved) ? saved : null;
    const local = !own && detected ? currencyForCountry(detected) : null;
    const pick = own ?? (local && available.includes(local) ? local : null);
    // A promise continuation: the only shape the repo's set-state-in-effect rule accepts.
    if (pick && pick !== fallback) {
      Promise.resolve(pick).then((code) => {
        setCurrency(code);
        auto.current = own ? null : code;
      });
    }
    // On arrival and when the location is known or changed; later changes come from the picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detected]);
  const choose = (code: string) => {
    setCurrency(code);
    auto.current = null;
    try {
      window.localStorage.setItem(CURRENCY_STORAGE_KEY, code);
    } catch {
      /* private mode: the choice lasts for this page only */
    }
  };
  const unpriceable = useCallback(
    (code: string) => {
      if (auto.current !== code || code === fallback) return false;
      auto.current = null;
      setCurrency(fallback);
      return true;
    },
    [fallback],
  );
  return [currency, choose, unpriceable] as const;
}

/** "$219" struck through, the launch price beside it, and the line saying until when. */
export function LaunchLine({ price, className = "" }: { price: PriceView; className?: string }) {
  if (!price.was || !price.note) return null;
  return (
    <p className={`text-[13px] font-semibold text-muted-foreground ${className}`}>
      <s aria-label={`Full price ${price.was.label}`}>{price.was.label}</s>{" "}
      <span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-extrabold text-amber-800">{price.note}</span>
    </p>
  );
}

/**
 * Under a local price: the dollar price it was made from, "same price
 * worldwide". The launch price with the full one struck through while the
 * local price shows one (`struck`); after credits, the dollars left to pay.
 * Nothing when the price is already in dollars.
 */
export function UsdLine({ price, struck = true, className = "" }: { price: PriceView | null | undefined; struck?: boolean; className?: string }) {
  const usd = usdReference(price);
  if (!usd) return null;
  const was = struck ? usd.was : null;
  return (
    <p className={`text-[12.5px] font-semibold text-muted-foreground ${className}`}>
      International price{" "}
      {was ? (
        <>
          <s aria-label={`Full price ${was}`}>{was}</s>{" "}
        </>
      ) : null}
      <span className="font-extrabold tabular-nums text-foreground/80">{usd.label}</span> · same price worldwide
    </p>
  );
}

export function BuyCard({
  slug,
  askParent,
  access,
  prices: initial,
  options,
  owned,
  compact = false,
  worth,
}: {
  slug: string;
  /** Where "Ask a parent to pay" goes: the pay-link section in the student's dashboard. */
  askParent?: string;
  /** "2 years access" | "Access until 31 May 2027" (`accessLine`). */
  access: string;
  prices: Record<string, PriceView>;
  options: { value: string; label: string; pinned?: boolean }[];
  /** Known on the student side only; the public page learns it from the server on Buy. */
  owned?: boolean;
  compact?: boolean;
  /** The pass only: what its contents cost bought one by one, per currency. */
  worth?: Record<string, number>;
}) {
  const codes = options.map((o) => o.value);
  const [currency, choose, unpriceable] = useBuyerCurrency(codes);
  const [prices, setPrices] = useState(initial);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The buyer's own offer per currency; `false` once the server says nobody is signed in.
  const [offers, setOffers] = useState<Record<string, OfferView> | false>({});
  const offer = offers ? (offers[currency] ?? null) : null;
  // What the Buy button charges: the buyer's own price when known, else today's price.
  const price = offer?.price ?? prices[currency] ?? null;
  const base = offer?.base ?? price;
  const isOwned = owned || !!offer?.owned;
  const refusal = offer?.refusal ?? null;
  const whole = price ? worth?.[price.currency] : undefined;
  const save = price && whole && whole > price.amount ? Math.round((whole - price.amount) * 100) / 100 : null;

  useEffect(() => {
    if (offers === false || offers[currency]) return;
    let live = true;
    offerAction(slug, currency)
      .then((mine) => {
        if (!live) return;
        if (mine) setOffers((all) => (all ? { ...all, [currency]: mine } : all));
        else setOffers(false);
      })
      .catch(() => live && setOffers(false));
    return () => {
      live = false;
    };
  }, [currency, offers, slug]);

  useEffect(() => {
    if (prices[currency]) return;
    let live = true;
    Promise.resolve().then(() => live && setQuoting(true));
    quoteAction(slug, currency)
      .then((quote) => {
        if (!live) return;
        if (quote) setPrices((all) => ({ ...all, [quote.currency]: quote }));
        else if (!unpriceable(currency)) setError(`We cannot price in ${currency} today. Choose another currency.`);
      })
      .catch(() => live && setError("We could not reach our server. Check your connection."))
      .finally(() => live && setQuoting(false));
    return () => {
      live = false;
    };
  }, [currency, prices, slug, unpriceable]);

  async function buy() {
    if (!price) return;
    setBusy(true);
    setError(null);
    const result = await startCheckoutAction({ slug, currency, expectedMinor: price.minor }).catch(() => null);
    if (!result) {
      setError("We could not reach our server. Nothing has been charged; try again.");
      setBusy(false);
      return;
    }
    if (!result.ok) {
      if ("signIn" in result && result.signIn) return void (window.location.href = result.signIn);
      if ("owned" in result && result.owned) return void (window.location.href = result.owned);
      if ("repriced" in result && result.repriced) setPrices((all) => ({ ...all, [result.repriced.currency]: result.repriced }));
      setError(result.error);
      setBusy(false);
      return;
    }
    openCheckout(result, (message) => {
      if (message) setError(message);
      setBusy(false);
    });
  }

  const methods =
    currency === "INR" ? "UPI, cards, netbanking and wallets" : "Visa, Mastercard, Amex and international methods";

  return (
    <div className="rounded-[1.25rem] border border-border bg-card p-5 shadow-[0_18px_40px_-24px_rgba(15,35,80,0.35)] sm:p-6">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        One-time payment · {access}
      </p>
      {offer && offer.credits.length > 0 && base ? (
        // Credits: today's price, each credit as its own line, then what this buyer pays.
        <dl className="mt-3 space-y-1.5 text-[14px] font-semibold" aria-live="polite">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">Price</dt>
            <dd className="tabular-nums text-foreground">
              {base.was ? <s className="mr-1.5 text-muted-foreground">{base.was.label}</s> : null}
              {base.label}
            </dd>
          </div>
          {offer.credits.map((line) => (
            <div key={line.label} className="flex items-baseline justify-between gap-3 text-emerald-700">
              <dt>Less: {line.label.replace(/^Your /, "your ")}</dt>
              <dd className="tabular-nums">{line.text}</dd>
            </div>
          ))}
          <div className="flex items-end justify-between gap-3 border-t border-border pt-2">
            <dt className="text-foreground">You pay</dt>
            <dd className="text-[2.2rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">{offer.price?.label}</dd>
          </div>
          {base.note ? <p className="text-[12px] font-semibold text-amber-800">{base.note}</p> : null}
        </dl>
      ) : null}
      <div className={`mt-2 min-h-[3.25rem] items-end gap-3 ${offer && offer.credits.length > 0 ? "hidden" : "flex"}`} aria-live="polite">
        {price ? (
          <p className="text-[2.6rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">{price.label}</p>
        ) : (
          <p className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
            {quoting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            {quoting ? "Pricing…" : "Choose a currency"}
          </p>
        )}
      </div>
      {price && !(offer && offer.credits.length > 0) ? <LaunchLine price={price} className="mt-2" /> : null}
      <UsdLine price={price} className="mt-1.5" />
      {offer?.upgradeUntil ? (
        <p className="mt-2 text-[12px] font-medium leading-snug text-muted-foreground">
          An upgrade: it runs until {new Date(offer.upgradeUntil).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, the same as what you hold.
        </p>
      ) : null}
      {whole && save && price ? (
        <p className="mt-2 text-[13px] font-semibold text-muted-foreground">
          <s>{priceLabel(whole, price.currency)}</s> bought one by one ·{" "}
          <span className="font-extrabold text-foreground">you save {priceLabel(save, price.currency)}</span>
        </p>
      ) : null}
      {price?.converted && (
        <p className="mt-2 text-[12px] font-medium leading-snug text-muted-foreground">
          Converted from the US dollar price at today&rsquo;s rate ({price.rateText}) and rounded. This is the amount
          you are charged.
        </p>
      )}

      <div className="mt-4">
        <span className="mb-1.5 block text-[12px] font-bold text-foreground">
          Pay in
        </span>
        <SearchSelect
          label="Currency to pay in"
          value={currency}
          onChange={(next) => {
            setError(null);
            choose(next);
          }}
          options={options}
          searchPlaceholder="Search currencies"
          className="flex h-11 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 text-left text-sm font-semibold text-foreground transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        />
      </div>

      {refusal && !isOwned ? (
        <p role="note" className="mt-4 rounded-xl border border-border bg-muted/60 px-3.5 py-3 text-[13px] font-semibold leading-snug text-foreground">
          {refusal}
        </p>
      ) : isOwned ? (
        <a
          href={`/student/resources/${slug}/`}
          className="mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-[15px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          Open it
        </a>
      ) : (
        <button
          type="button"
          onClick={buy}
          disabled={busy || !price}
          className="mt-4 inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-secondary text-[15px] font-extrabold text-secondary-foreground shadow-[0_1px_2px_rgba(15,35,80,0.14)] transition-[background-color,transform] duration-150 hover:brightness-[1.04] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <LockKeyhole aria-hidden className="size-4" />}
          {busy ? "Opening secure checkout…" : price ? `Buy for ${price.label}` : "Buy"}
        </button>
      )}
      {!isOwned && !refusal && askParent ? (
        <a
          href={askParent}
          className="mt-2.5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[14px] font-bold text-foreground transition-colors hover:border-foreground/40"
        >
          <Send aria-hidden className="size-4" />
          Ask a parent to pay
        </a>
      ) : null}
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] font-semibold text-destructive">
          {error}
        </p>
      )}

      {!compact && (
        <ul className="mt-5 space-y-2 border-t border-border pt-4 text-[13px] font-medium text-foreground/85">
          {[
            "Opens the moment you pay, on any device",
            "Final answers marked instantly, with worked solutions",
            methods,
          ].map((line) => (
            <li key={line} className="flex items-start gap-2">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              {line}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-[11px] font-medium text-muted-foreground">
        Secure payment by Razorpay. Nothing renews automatically.
      </p>
    </div>
  );
}

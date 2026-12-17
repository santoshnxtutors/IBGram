"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import { Check, Loader2, LockKeyhole, Send } from "lucide-react";

import { SearchSelect } from "@/components/ui/search-select";
import { confirmPaymentAction, quoteAction, startCheckoutAction } from "@/lib/resources/checkout-actions";
import { CURRENCY_STORAGE_KEY, priceLabel, type PriceView } from "@/lib/resources/money";
import { accessLabel } from "@/lib/resources/types";

/**
 * The one way to buy a resource: price in the buyer's currency, Buy, Razorpay
 * Checkout, confirmed on the server, straight into the workspace.
 *
 * The currency starts as the one the buyer chose last time, else USD, and the
 * picker is always there. Prices for the
 * common currencies arrive with the page; any other is priced by the server
 * on demand. The figure shown is the figure charged: the server refuses to
 * open Checkout at any other amount.
 */

type RazorpayResponse = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type RazorpayCheckout = new (options: Record<string, unknown>) => {
  open: () => void;
  on: (event: string, handler: (response: { error?: { description?: string } }) => void) => void;
};

export function useBuyerCurrency(available: string[], fallback = "USD") {
  const [currency, setCurrency] = useState(fallback);
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(CURRENCY_STORAGE_KEY);
    } catch {
      saved = null;
    }
    // Dollars unless the buyer picked something else on an earlier visit.
    // A promise continuation: the only shape the repo's set-state-in-effect rule accepts.
    if (saved && saved !== fallback && available.includes(saved)) Promise.resolve(saved).then(setCurrency);
    // Once, on arrival: later changes come from the picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const choose = (code: string) => {
    setCurrency(code);
    try {
      window.localStorage.setItem(CURRENCY_STORAGE_KEY, code);
    } catch {
      /* private mode: the choice lasts for this page only */
    }
  };
  return [currency, choose] as const;
}

export function BuyCard({
  slug,
  title,
  accessDays,
  prices: initial,
  options,
  owned,
  compact = false,
  worth,
}: {
  slug: string;
  /** For the "Send to a parent" message. */
  title?: string;
  accessDays: number;
  prices: Record<string, PriceView>;
  options: { value: string; label: string; pinned?: boolean }[];
  /** Known on the student side only; the public page learns it from the server on Buy. */
  owned?: boolean;
  compact?: boolean;
  /** The pass only: what its contents cost bought one by one, per currency. */
  worth?: Record<string, number>;
}) {
  const codes = options.map((o) => o.value);
  const [currency, choose] = useBuyerCurrency(codes);
  const [prices, setPrices] = useState(initial);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const price = prices[currency] ?? null;
  const whole = price ? worth?.[price.currency] : undefined;
  const save = price && whole && whole > price.amount ? Math.round((whole - price.amount) * 100) / 100 : null;

  useEffect(() => {
    if (prices[currency]) return;
    let live = true;
    Promise.resolve().then(() => live && setQuoting(true));
    quoteAction(slug, currency)
      .then((quote) => {
        if (!live) return;
        if (quote) setPrices((all) => ({ ...all, [quote.currency]: quote }));
        else setError(`We cannot price in ${currency} today. Choose another currency.`);
      })
      .catch(() => live && setError("We could not reach our server. Check your connection."))
      .finally(() => live && setQuoting(false));
    return () => {
      live = false;
    };
  }, [currency, prices, slug]);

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
    const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
    if (!Razorpay) {
      setError("The payment window is still loading. Press Buy again in a moment.");
      setBusy(false);
      return;
    }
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
        const done = await confirmPaymentAction({
          orderId: response.razorpay_order_id,
          paymentId: response.razorpay_payment_id,
          signature: response.razorpay_signature,
        }).catch(() => null);
        if (done?.ok) window.location.href = done.href;
        else {
          setError(done?.error ?? "Payment received. It unlocks within minutes; check My Resources.");
          setBusy(false);
        }
      },
      modal: { ondismiss: () => setBusy(false) },
    });
    checkout.on("payment.failed", (response) => {
      setError(response?.error?.description ?? "The payment did not go through. Nothing was charged; try again.");
      setBusy(false);
    });
    checkout.open();
  }

  const methods =
    currency === "INR" ? "UPI, cards, netbanking and wallets" : "Visa, Mastercard, Amex and international methods";

  return (
    <div className="rounded-[1.25rem] border border-border bg-card p-5 shadow-[0_18px_40px_-24px_rgba(15,35,80,0.35)] sm:p-6">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        One-time payment · {accessLabel(accessDays)} access
      </p>
      <div className="mt-2 flex min-h-[3.25rem] items-end gap-3" aria-live="polite">
        {price ? (
          <p className="text-[2.6rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">{price.label}</p>
        ) : (
          <p className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
            {quoting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            {quoting ? "Pricing…" : "Choose a currency"}
          </p>
        )}
      </div>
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

      {owned ? (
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
      {!owned && title ? (
        <a
          href={`https://wa.me/?text=${encodeURIComponent(`Could you get this for my revision? ${title}${price ? `, ${price.label}` : ""}: https://www.ibgram.com/resources/${slug}/`)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2.5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[14px] font-bold text-foreground transition-colors hover:border-foreground/40"
        >
          <Send aria-hidden className="size-4" />
          Send to a parent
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

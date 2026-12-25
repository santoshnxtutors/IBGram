"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import { Loader2, LockKeyhole } from "lucide-react";

import { SearchSelect } from "@/components/ui/search-select";
import { openCheckout, useBuyerCurrency, UsdLine } from "@/components/resources/BuyCard";
import type { PriceView } from "@/lib/resources/money";
import { confirmPayLinkAction, payLinkCheckoutAction, payLinkQuoteAction } from "@/lib/resources/pay-link-actions";

/**
 * The parent's side of a pay link: the price in their own currency (picked
 * from their location the way the tutor payment form picks it; US dollars
 * where we cannot charge in theirs), their email for the receipt, Pay,
 * Razorpay Checkout. No account. The figure shown is the figure charged: the
 * server refuses any other amount.
 */
export function PayLinkCheckout({
  token,
  student,
  prices: initial,
  options,
}: {
  token: string;
  student: string;
  prices: Record<string, PriceView>;
  options: { value: string; label: string; pinned?: boolean }[];
}) {
  const [currency, choose, unpriceable] = useBuyerCurrency(options.map((o) => o.value));
  const [prices, setPrices] = useState(initial);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const price = prices[currency] ?? null;

  useEffect(() => {
    if (prices[currency]) return;
    let live = true;
    Promise.resolve().then(() => live && setQuoting(true));
    payLinkQuoteAction(token, currency)
      .then((quote) => {
        if (!live) return;
        if (quote) setPrices((all) => ({ ...all, [quote.currency]: quote }));
        else if (!unpriceable(currency)) setError(`We cannot price in ${currency} today. Choose US dollars.`);
      })
      .catch(() => live && setError("We could not reach our server. Check your connection."))
      .finally(() => live && setQuoting(false));
    return () => {
      live = false;
    };
  }, [currency, prices, token, unpriceable]);

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (!price) return;
    setBusy(true);
    setError(null);
    const result = await payLinkCheckoutAction({ token, currency, expectedMinor: price.minor, name, email }).catch(() => null);
    if (!result) {
      setError("We could not reach our server. Nothing has been charged; try again.");
      return setBusy(false);
    }
    if (!result.ok) {
      if ("done" in result && result.done) return void window.location.reload();
      if ("repriced" in result && result.repriced) setPrices((all) => ({ ...all, [result.repriced.currency]: result.repriced }));
      setError(result.error);
      return setBusy(false);
    }
    openCheckout(
      result,
      (message) => {
        if (message) setError(message);
        setBusy(false);
      },
      (proof) => confirmPayLinkAction(token, proof),
    );
  }

  const methods = currency === "INR" ? "UPI, cards, netbanking and wallets" : "Visa, Mastercard, Amex and other cards from any country";
  const input =
    "h-11 w-full rounded-xl border border-[#d5deea] bg-white px-3.5 text-[15px] text-[#0b1530] placeholder:text-[#8a97ad] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8]";

  return (
    <form onSubmit={pay} className="rounded-[1.25rem] border border-[#e3eaf3] bg-white p-5 shadow-[0_18px_40px_-24px_rgba(15,35,80,0.35)] sm:p-6">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5b6b86]">One-time payment · no account needed</p>
      <div className="mt-2 flex min-h-[3.25rem] items-end" aria-live="polite">
        {price ? (
          <p className="text-[2.6rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{price.label}</p>
        ) : (
          <p className="flex items-center gap-2 text-sm font-semibold text-[#5b6b86]">
            {quoting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            {quoting ? "Pricing…" : "Choose a currency"}
          </p>
        )}
      </div>
      {/* No launch price is struck through here, so no dollar one either. */}
      <UsdLine price={price} struck={false} className="mt-1.5" />
      {price?.converted && (
        <p className="mt-2 text-[12px] font-medium leading-snug text-[#5b6b86]">
          Converted from the US dollar price at today&rsquo;s rate ({price.rateText}) and rounded. This is the amount you are charged.
        </p>
      )}

      <div className="mt-4 grid gap-3">
        <div>
          <span className="mb-1.5 block text-[12px] font-bold">Pay in</span>
          <SearchSelect
            label="Currency to pay in"
            value={currency}
            onChange={(next) => {
              setError(null);
              choose(next);
            }}
            options={options}
            searchPlaceholder="Search currencies"
            className="flex h-11 w-full items-center justify-between gap-2 rounded-xl border border-[#d5deea] bg-white px-3.5 text-left text-sm font-semibold transition-colors hover:border-[#1c47a8]/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8]"
          />
        </div>
        <label className="grid gap-1.5">
          <span className="text-[12px] font-bold">Your email, for the receipt</span>
          <input type="email" required inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" maxLength={254} className={input} />
        </label>
        <label className="grid gap-1.5">
          <span className="text-[12px] font-bold">
            Your name <span className="font-medium text-[#5b6b86]">(optional; {student} sees who paid)</span>
          </span>
          <input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={input} />
        </label>
      </div>

      <button
        type="submit"
        disabled={busy || !price}
        className="mt-4 inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-secondary text-[15px] font-extrabold text-secondary-foreground shadow-[0_1px_2px_rgba(15,35,80,0.14)] transition-[filter,transform] duration-150 hover:brightness-[1.04] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <LockKeyhole aria-hidden className="size-4" />}
        {busy ? "Opening secure checkout…" : price ? `Pay ${price.label}` : "Pay"}
      </button>
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-[#a32020]/30 bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">
          {error}
        </p>
      )}
      <p className="mt-4 text-[12px] font-medium leading-relaxed text-[#5b6b86]">
        {methods}. Secure payment by Razorpay; we never see your card. Nothing renews automatically.
      </p>
    </form>
  );
}

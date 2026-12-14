/**
 * "Make a payment" — the open-amount form.
 *
 * This is the ORIGINAL payment form, restored deliberately. It serves the
 * case the plan checkout cannot: somebody who already has an arrangement with
 * a tutor and simply needs to pay an agreed figure. A fee settled over a
 * call, a part payment, a month that was priced differently — none of those
 * fit a four-plan catalogue, and refusing them would mean the person cannot
 * pay at all.
 *
 * It is NOT the default route into buying lessons. `/payment/?tutor=&plan=`
 * quotes from the tutor's own rate and the amount is not editable, because a
 * NEW purchase should never ask a parent to invent a number. That path is
 * what a tutor profile links to.
 *
 * So the two live side by side, and the URL decides:
 *
 *   /payment/                      -> this form, open amount
 *   /payment/?tutor=X              -> that tutor's plans
 *   /payment/?tutor=X&plan=Y       -> one plan, priced, not editable
 */
"use client";

import Script from "next/script";
import { useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchSelect, type Option } from "@/components/ui/search-select";
import { CURRENCIES, DIAL_CODES, checkoutDisplayConfig, currencyForCountry, minorUnitFactor } from "@/lib/payment-options";
import { useDetectedCountry } from "@/lib/use-detected-country";

const currencyName = new Intl.DisplayNames(["en"], { type: "currency" });
const regionName = new Intl.DisplayNames(["en"], { type: "region" });

const COUNTRY_OPTIONS: Option[] = Object.entries(DIAL_CODES)
  .map(([code, dial]) => ({ value: code, label: `${regionName.of(code) ?? code} (+${dial})` }))
  .sort((a, b) => Number(b.value === "IN") - Number(a.value === "IN") || a.label.localeCompare(b.label));

const CURRENCY_OPTIONS: Option[] = CURRENCIES.map((code) => ({ value: code, label: `${code} - ${currencyName.of(code)}` }));

const OTHER_TUTOR = "other";

type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  image?: string;
  prefill?: { name?: string; email?: string; contact?: string };
  notes?: Record<string, string>;
  theme?: { color: string };
  config?: ReturnType<typeof checkoutDisplayConfig>;
  handler: () => void;
  modal?: { ondismiss?: () => void };
};

type RazorpayCheckout = new (options: RazorpayOptions) => {
  open: () => void;
  on: (event: string, handler: () => void) => void;
};

const field =
  "h-12 w-full min-w-0 rounded-xl border border-border bg-background px-4 font-semibold text-foreground outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground/70 hover:border-primary/40 focus:border-primary focus:ring-4 focus:ring-primary/10";
const caption = "mb-2 block text-[11px] font-black uppercase tracking-[0.14em] text-muted-foreground";

export function FreeAmountForm({ tutors, defaultTutorId }: { tutors: { id: string; name: string }[]; defaultTutorId?: string }) {
  const [currency, setCurrency] = useState("INR");
  const [country, setCountry] = useState("IN");
  // Pre-select phone code and currency from the visitor's detected country, until they pick their own.
  const detected = useDetectedCountry();
  const [pickedCountry, setPickedCountry] = useState(false);
  const [pickedCurrency, setPickedCurrency] = useState(false);
  const [appliedFor, setAppliedFor] = useState<string | null>(null);
  if (detected && detected !== appliedFor) {
    setAppliedFor(detected);
    if (!pickedCountry) setCountry(detected);
    if (!pickedCurrency) setCurrency(currencyForCountry(detected));
  }
  const [tutorId, setTutorId] = useState(defaultTutorId ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tutorOptions: Option[] = [
    ...tutors.map((t) => ({ value: t.id, label: t.name })),
    { value: OTHER_TUTOR, label: "Not decided yet / Other", pinned: true },
  ];

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!tutorId) {
      setError("Please select your tutor.");
      return;
    }
    const payload = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/payment/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Could not start the payment.");

      const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
      if (!Razorpay) throw new Error("Payment system is still loading. Please try again.");

      // Whether it succeeds, fails or is closed, the result page re-checks the real status with Razorpay.
      const result = `/payment/?order_id=${json.orderId}`;
      const checkout = new Razorpay({
        key: json.keyId,
        order_id: json.orderId,
        amount: json.amount,
        currency: json.currency,
        name: "IB Gram",
        description: payload.note?.trim() || "IB & IGCSE tutoring",
        image: "/images/logo.png",
        prefill: {
          name: payload.name,
          email: payload.email,
          contact: `+${DIAL_CODES[payload.country] ?? ""}${payload.phone.replace(/\D/g, "").replace(/^0+/, "")}`,
        },
        theme: { color: "#f7941d" },
        // INR shows every method (UPI apps, netbanking, wallets); other currencies cards only.
        config: checkoutDisplayConfig(json.currency),
        handler: () => {
          window.location.href = result;
        },
        modal: { ondismiss: () => setLoading(false) },
      });
      checkout.on("payment.failed", () => {
        window.location.href = result;
      });
      checkout.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the payment.");
      setLoading(false);
    }
  }

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" />
      <form
        onSubmit={handleSubmit}
        /**
         * ONE twelve-column grid for the whole form.
         *
         * Every row used to size itself: `flex-1` here, a fixed `w-40 sm:w-60`
         * there, and three different gaps. Nothing lined up with anything
         * below it, and two specific faults were visible on screen —
         *
         *   1. `flex-1` with no `min-w-0` on the email column. A flex item
         *      will not shrink below its content, and that column holds a
         *      long helper sentence, so it took more than half and left
         *      "Full name" visibly narrower than "Email" beside it.
         *   2. The country and currency selects were a fixed width that
         *      matched no other row, so the second column started at a
         *      different x on every line.
         *
         * A single grid fixes both by construction: columns are fractions of
         * the same track, so they cannot disagree, and `min-w-0` on each cell
         * means long content truncates rather than pushing its neighbour.
         */
        className="grid grid-cols-1 gap-x-5 gap-y-5 rounded-3xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(16,24,40,0.04),0_16px_40px_-16px_rgba(16,24,40,0.14)] sm:grid-cols-12 sm:p-9"
      >
        <label className="min-w-0 sm:col-span-6">
          <span className={caption}>Full name</span>
          <input required name="name" minLength={3} maxLength={100} autoComplete="name" className={field} />
        </label>

        <label className="min-w-0 sm:col-span-6">
          <span className={caption}>Email</span>
          <input required name="email" type="email" maxLength={100} autoComplete="email" className={field} />
          <span className="mt-2 block text-xs font-medium leading-relaxed text-muted-foreground">
            Use your IB Gram login email — your chat with this tutor unlocks on it.
          </span>
        </label>

        <div className="min-w-0 sm:col-span-12">
          <span className={caption}>Mobile number</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="min-w-0 sm:col-span-4">
              <SearchSelect
                name="country"
                label="Country"
                value={country}
                onChange={(value) => { setPickedCountry(true); setCountry(value); }}
                options={COUNTRY_OPTIONS}
                searchPlaceholder="Search country or code"
              />
            </div>
            <div className="flex h-12 min-w-0 items-center rounded-xl border border-border bg-background transition-colors focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/10 sm:col-span-8">
              <span className="shrink-0 pl-4 font-semibold text-muted-foreground">+{DIAL_CODES[country]}</span>
              <input
                required
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                maxLength={20}
                aria-label="Mobile number"
                placeholder={country === "IN" ? "10-digit mobile number" : "Mobile number"}
                className="h-full min-w-0 flex-1 bg-transparent px-2 font-semibold outline-none placeholder:font-normal placeholder:text-muted-foreground/70"
              />
            </div>
          </div>
        </div>

        <div className="min-w-0 sm:col-span-12">
          <span className={caption}>Tutor</span>
          <SearchSelect
            name="tutorId"
            label="Tutor"
            value={tutorId}
            onChange={setTutorId}
            options={tutorOptions}
            placeholder="Select your tutor"
            searchPlaceholder={`Search ${tutors.length} tutors by name`}
          />
        </div>

        {/* The same 4 / 8 split as the mobile row above, so the second column
            starts at the same x on both lines. */}
        <div className="min-w-0 sm:col-span-4">
          <span className={caption}>Currency</span>
          <SearchSelect
            name="currency"
            label="Currency"
            value={currency}
            onChange={(value) => { setPickedCurrency(true); setCurrency(value); }}
            options={CURRENCY_OPTIONS}
            searchPlaceholder="Search currency"
          />
        </div>

        <label className="min-w-0 sm:col-span-8">
          <span className={caption}>Amount</span>
          <input
            required
            name="amount"
            type="number"
            inputMode="decimal"
            min={1}
            step={1 / minorUnitFactor(currency)}
            placeholder={`Amount in ${currency}`}
            className={field}
          />
        </label>

        <label className="min-w-0 sm:col-span-12">
          <span className={caption}>Payment for (optional)</span>
          <input name="note" minLength={3} maxLength={200} placeholder="e.g. IB Maths tutoring, October" className={field} />
        </label>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 sm:col-span-12">
            {error}
          </p>
        )}

        <Button type="submit" disabled={loading} className="mt-1 h-14 w-full rounded-xl text-base font-black shadow-lg shadow-primary/20 transition-shadow hover:shadow-xl hover:shadow-primary/25 sm:col-span-12">
          <Lock className="size-4" />
          {loading ? "Opening secure checkout..." : "Pay securely"}
        </Button>

        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-center text-xs text-muted-foreground sm:col-span-12">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />
            256-bit SSL encrypted
          </span>
          <span>PCI DSS compliant checkout by Razorpay</span>
          <span>IB Gram never sees or stores your card details</span>
        </div>
      </form>
    </>
  );
}

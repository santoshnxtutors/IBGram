"use client";

import Script from "next/script";
import { useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchSelect, type Option } from "@/components/ui/search-select";
import { DIAL_CODES, checkoutDisplayConfig } from "@/lib/payment-options";
import { useDetectedCountry } from "@/lib/use-detected-country";

/**
 * Who is paying — and nothing about what it costs.
 *
 * The amount used to be a box in this form. It is now a prop, already quoted
 * and already formatted by the server from `quotePlan()`, and this component
 * does no money arithmetic at all: it collects a name, an address, a number
 * and (when the tutor lists any) a subject, then asks the server for an order.
 * The server re-derives the price from the tutor's row, so nothing a browser
 * sends can change what is charged.
 */

const regionName = new Intl.DisplayNames(["en"], { type: "region" });

const COUNTRY_OPTIONS: Option[] = Object.entries(DIAL_CODES)
  .map(([code, dial]) => ({ value: code, label: `${regionName.of(code) ?? code} (+${dial})` }))
  .sort((a, b) => Number(b.value === "IN") - Number(a.value === "IN") || a.label.localeCompare(b.label));

type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  image?: string;
  prefill?: { name?: string; email?: string; contact?: string };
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

export function PaymentForm({
  tutorSlug,
  tutorName,
  planId,
  planName,
  sessions,
  /** Already exact and already formatted, by the server. Display only. */
  amountLabel,
  /** The currency picked under "Pay in". Sent as a choice; the server converts the amount itself. */
  currency,
  subjects,
  prefill,
}: {
  tutorSlug: string;
  tutorName: string;
  planId: string;
  planName: string;
  sessions: number;
  amountLabel: string;
  currency: string;
  subjects: string[];
  /** The signed-in account's name and login email; both stay editable. */
  prefill?: { name?: string; email?: string };
}) {
  const [country, setCountry] = useState("IN");
  // Pre-select the phone code from the visitor's detected country, until they pick their own.
  // The currency is not touched here: on a plan it is the server's quote, chosen with "Pay in".
  const detected = useDetectedCountry();
  const [pickedCountry, setPickedCountry] = useState(false);
  const [appliedFor, setAppliedFor] = useState<string | null>(null);
  if (detected && detected !== appliedFor) {
    setAppliedFor(detected);
    if (!pickedCountry) setCountry(detected);
  }
  const [subject, setSubject] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subjectOptions: Option[] = subjects.map((name) => ({ value: name, label: name }));

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/payment/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: String(form.get("name") ?? ""),
          email: String(form.get("email") ?? ""),
          country,
          phone: String(form.get("phone") ?? ""),
          tutor: tutorSlug,
          plan: planId,
          currency,
          ...(subject ? { subject } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Could not start the payment.");

      const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
      if (!Razorpay) throw new Error("The payment window has not finished loading. Press Pay again in a moment.");

      // Whether it succeeds, fails or is closed, the result page re-checks the real status with Razorpay.
      const result = `/payment/?order_id=${json.orderId}`;
      const phone = String(form.get("phone") ?? "").replace(/\D/g, "").replace(/^0+/, "");
      const checkout = new Razorpay({
        key: json.keyId,
        order_id: json.orderId,
        // Straight from the server's own quote. Nothing here recomputes it.
        amount: json.amount,
        currency: json.currency,
        name: "IB Gram",
        description: `${planName}${subject ? ` · ${subject}` : ""} with ${tutorName}`,
        image: "/images/logo.png",
        prefill: {
          name: String(form.get("name") ?? ""),
          email: String(form.get("email") ?? ""),
          contact: `+${DIAL_CODES[country] ?? ""}${phone}`,
        },
        // Razorpay's own widget config, not a page colour: its modal takes a
        // hex and has no access to our tokens.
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
        /* The same twelve-column grid as the open-amount form, so the two
           checkouts are laid out by one rule rather than two. See the long
           note there for the faults it removes. */
        className="grid grid-cols-1 gap-x-5 gap-y-5 rounded-3xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(16,24,40,0.04),0_16px_40px_-16px_rgba(16,24,40,0.14)] sm:grid-cols-12 sm:p-9"
      >
        <label className="min-w-0 sm:col-span-6">
          <span className={caption}>Full name</span>
          <input required name="name" minLength={3} maxLength={100} autoComplete="name" defaultValue={prefill?.name} className={field} />
        </label>

        <label className="min-w-0 sm:col-span-6">
          <span className={caption}>Email</span>
          <input required name="email" type="email" maxLength={100} autoComplete="email" defaultValue={prefill?.email} className={field} />
          <span className="mt-2 block text-xs font-medium leading-relaxed text-muted-foreground">
            Use your IB Gram login email — the package and your chat with {tutorName} land on it.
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
                placeholder={country === "IN" ? "10-digit mobile" : "Mobile number"}
                className="h-full min-w-0 flex-1 bg-transparent px-2 font-semibold outline-none placeholder:font-normal placeholder:text-muted-foreground/70"
              />
            </div>
          </div>
        </div>

        {/* Only the tutor's own subjects, and only when they have listed any.
            A free-text subject box would put a subject nobody teaches on the
            package. */}
        {subjectOptions.length > 0 && (
          <div className="min-w-0 sm:col-span-12">
            <span className={caption}>Subject (optional)</span>
            <SearchSelect
              name="subject"
              label="Subject"
              value={subject}
              onChange={setSubject}
              options={subjectOptions}
              placeholder="Choose a subject"
              searchPlaceholder={`Search ${tutorName}'s subjects`}
            />
          </div>
        )}

        {/* On the thing that failed, and it stays until it is fixed. A payment
            failure is never a toast that disappears. */}
        {error && (
          <p
            role="alert"
            className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 sm:col-span-12"
          >
            {error}
          </p>
        )}

        <Button type="submit" disabled={loading} className="mt-1 h-14 w-full rounded-xl text-base font-black shadow-lg shadow-primary/20 transition-shadow hover:shadow-xl hover:shadow-primary/25 sm:col-span-12">
          <Lock className="size-4" />
          {loading ? "Opening secure checkout…" : `Pay ${amountLabel}`}
        </Button>
        <p className="text-center text-xs text-muted-foreground sm:col-span-12">
          {sessions} {sessions === 1 ? "lesson" : "lessons"} with {tutorName}. The amount is fixed by the plan.{" "}
          {currency === "INR"
            ? "Pay by UPI (GPay, PhonePe, Paytm), card or netbanking."
            : `Card payment in ${currency}. To pay by UPI, choose INR under “Pay in”.`}
        </p>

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

"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useMemo, useState } from "react";
import { Building2, GraduationCap, House, Loader2, LockKeyhole, Minus, Plus, Users } from "lucide-react";

import { SearchSelect } from "@/components/ui/search-select";
import { licenseQuoteAction, startCheckoutAction } from "@/lib/resources/checkout-actions";
import { offPerLearner, plansFor, quote, type PlanKey, type PlanOverrides } from "@/lib/resources/license-plans";
import { priceLabel, usdLabel, type PriceView } from "@/lib/resources/money";

import { openCheckout, useBuyerCurrency, UsdLine } from "./BuyCard";

/**
 * Several logins for one resource: a study group, a tutor and their students,
 * or a school. One person pays and manages it; every learner gets their own
 * login, progress and watermark. The figure shown is always the server's: the
 * dollar quote is computed here for instant feedback, the charged amount by
 * `licenseQuoteAction` / `startCheckoutAction` from the same rules.
 *
 * `family`: the Family Pass, sold only this way: two children's logins for
 * the pass's own price, with a parent view. No plan choice, no seat count.
 */

const ICON: Record<PlanKey, typeof Users> = { group: Users, tutor: GraduationCap, school: Building2, family: House };
/** What each plan asks of the buyer, said before they press Buy. */
const NEEDS: Record<PlanKey, string> = {
  group: "No checks · one login is yours",
  tutor: "For IBGram tutor accounts",
  school: "Needs a one-time school check",
  family: "Two children · parent view",
};

export function TeamBuyCard({
  slug,
  singleUsd,
  overrides,
  options,
  family = false,
}: {
  slug: string;
  /** Today's single price (`effectivePrice`): a launch price while it runs. */
  singleUsd: number;
  overrides?: PlanOverrides | null;
  options: { value: string; label: string; pinned?: boolean }[];
  family?: boolean;
}) {
  const plans = useMemo(() => plansFor(overrides, { family }), [overrides, family]);
  const [currency, choose, unpriceable] = useBuyerCurrency(options.map((o) => o.value));
  const [planKey, setPlanKey] = useState<PlanKey>(plans.find((p) => p.key === "tutor")?.key ?? plans[0]?.key ?? "group");
  const plan = plans.find((p) => p.key === planKey) ?? plans[0];
  const [seats, setSeats] = useState(plan?.minSeats ?? 2);
  const [price, setPrice] = useState<PriceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [apply, setApply] = useState<string | null>(null);

  const usd = plan ? quote(singleUsd, plan.key, seats, overrides, { family }) : null;
  // Plain values, not the quote object: a new object every render would re-run the effect, whose answer re-renders: a request loop.
  const usdPlan = usd?.plan;
  const usdSeats = usd?.seats;

  useEffect(() => {
    if (!usdPlan || !usdSeats) return;
    let live = true;
    const timer = setTimeout(() => {
      licenseQuoteAction(slug, usdPlan, usdSeats, currency)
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
  }, [slug, currency, usdPlan, usdSeats, unpriceable]);

  if (!plan) return null;

  function pick(key: PlanKey) {
    const next = plans.find((p) => p.key === key);
    if (!next) return;
    setPlanKey(key);
    setSeats((n) => Math.min(next.maxSeats, Math.max(next.minSeats, n)));
    setPrice(null);
    setError(null);
  }

  function step(by: number) {
    setSeats((n) => Math.min(plan.maxSeats, Math.max(plan.minSeats, n + by)));
    setPrice(null);
  }

  async function buy() {
    if (!usd || !price) return;
    setBusy(true);
    setError(null);
    setApply(null);
    const result = await startCheckoutAction({ slug, currency, expectedMinor: price.minor, plan: usd.plan, seats: usd.seats }).catch(() => null);
    if (!result) {
      setError("We could not reach our server. Nothing has been charged; try again.");
      return setBusy(false);
    }
    if (!result.ok) {
      if ("signIn" in result && result.signIn) return window.location.assign(result.signIn);
      if ("repriced" in result && result.repriced) setPrice(result.repriced);
      if ("apply" in result && result.apply) setApply(result.apply);
      setError(result.error);
      return setBusy(false);
    }
    openCheckout(result, (message) => {
      if (message) setError(message);
      setBusy(false);
    });
  }

  // Per-login prices are set in dollars: "$119" when paying in dollars, else "US$119", so it is not read as local dollars or pesos.
  const showUsd = (n: number) => (currency === "USD" ? priceLabel(n, "USD") : usdLabel(n));

  return (
    <div className="@container rounded-[1.25rem] border border-border bg-card p-5 sm:p-6">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {family ? "For a parent · one payment" : "For groups, tutors and schools"}
      </p>
      <h2 className="mt-1.5 text-[1.15rem] font-extrabold tracking-[-0.02em] text-foreground">
        {family ? "Two children, every course" : "Several logins, one payment"}
      </h2>
      <p className="mt-1 text-[13px] font-medium leading-snug text-muted-foreground">
        {family
          ? "Each child gets their own login, progress and mocks. You add them by email and see how both are doing."
          : "Every learner gets their own login, progress and mocks. You add or change learners by email."}
      </p>

      {/* Plans and the fields under them share one three-column grid, so their edges line up. Every
          plan stacks the same four lines, and its badge sits on the bottom edge whatever the text above. */}
      <div role="radiogroup" aria-label="Plan" className={`mt-4 grid gap-3 ${family ? "" : "@2xl:grid-cols-3"}`} hidden={family}>
        {plans.map((p) => {
          const Icon = ICON[p.key];
          const on = p.key === plan.key;
          return (
            <button
              key={p.key}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => pick(p.key)}
              className={`flex cursor-pointer flex-col items-start rounded-xl border px-4 py-3.5 text-left transition-colors ${
                on ? "border-primary bg-primary/5" : "border-border hover:border-foreground/30"
              }`}
            >
              <span className="flex items-center gap-2">
                <Icon aria-hidden className={`size-[18px] shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`} />
                <span className="text-[14px] font-extrabold text-foreground">{p.name}</span>
              </span>
              <span className="mt-1 text-[12px] font-semibold tabular-nums text-muted-foreground">
                {p.minSeats}–{p.maxSeats} logins · {showUsd(Math.round(singleUsd * p.share * 100) / 100)} each
              </span>
              <span className="mt-1 text-[13px] font-extrabold text-emerald-700">{offPerLearner(p)}</span>
              <span className="mt-1.5 text-[12.5px] font-medium leading-snug text-muted-foreground">{p.audience}</span>
              <span className="mt-auto pt-3">
                <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${p.key === "group" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                  {NEEDS[p.key]}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 grid gap-3 @md:grid-cols-2 @2xl:grid-cols-3">
        <div hidden={family}>
          <span className="mb-1.5 block text-[12px] font-bold text-foreground">Logins</span>
          <div className="flex items-center gap-1.5">
            <button type="button" aria-label="Fewer logins" onClick={() => step(-1)} disabled={seats <= plan.minSeats} className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl border border-border bg-background disabled:cursor-not-allowed disabled:opacity-40">
              <Minus aria-hidden className="size-4" />
            </button>
            <input
              aria-label="Number of logins"
              inputMode="numeric"
              value={seats}
              onChange={(e) => {
                const n = Number(e.target.value.replace(/\D/g, ""));
                if (Number.isFinite(n)) setSeats(n);
                setPrice(null);
              }}
              onBlur={() => step(0)}
              className="h-11 w-full min-w-0 flex-1 rounded-xl border border-border bg-background text-center text-[15px] font-extrabold tabular-nums"
            />
            <button type="button" aria-label="More logins" onClick={() => step(1)} disabled={seats >= plan.maxSeats} className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl border border-border bg-background disabled:cursor-not-allowed disabled:opacity-40">
              <Plus aria-hidden className="size-4" />
            </button>
          </div>
        </div>
        <div className={family ? "@md:col-span-2 @2xl:col-span-3" : "@2xl:col-span-2"}>
          <span className="mb-1.5 block text-[12px] font-bold text-foreground">Pay in</span>
          <SearchSelect
            label="Currency to pay in"
            value={currency}
            onChange={(next) => {
              setError(null);
              setPrice(null);
              choose(next);
            }}
            options={options}
            searchPlaceholder="Search currencies"
            className="flex h-11 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 text-left text-sm font-semibold text-foreground transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
        </div>
      </div>

      {/* The total with its button on the right once there is room; on a phone the button goes full width under it. */}
      <div className="mt-4 rounded-xl bg-muted/60 p-4 @2xl:flex @2xl:items-center @2xl:justify-between @2xl:gap-6">
        <div className="min-w-0" aria-live="polite">
          {usd ? (
            <>
              <p className="text-[1.9rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">
                {price ? price.label : <Loader2 aria-label="Pricing" className="size-[1.9rem] animate-spin p-1 text-muted-foreground" />}
              </p>
              <UsdLine price={price} struck={false} className="mt-1.5" />
              <p className="mt-1.5 text-[12.5px] font-semibold text-muted-foreground">
                {family
                  ? "2 children's logins · every DP and MYP course · parent view of both"
                  : `${seats} logins · ${showUsd(usd.seatUsd)} each (${offPerLearner(plan)}) · saves ${showUsd(usd.savingUsd)} on buying ${seats} singles${plan.teacherView ? " · teacher view included" : ""}`}
              </p>
            </>
          ) : (
            <p className="text-[13px] font-semibold text-muted-foreground">
              Choose {plan.minSeats}–{plan.maxSeats} logins. For more, contact us for a school quote.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={buy}
          disabled={busy || !price || !usd}
          className="mt-3.5 inline-flex h-12 w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-6 text-[15px] font-extrabold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60 @2xl:mt-0 @2xl:w-auto @2xl:min-w-64"
        >
          {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <LockKeyhole aria-hidden className="size-4" />}
          {busy ? "Opening secure checkout…" : price ? (family ? `Buy the Family Pass for ${price.label}` : `Buy ${seats} logins for ${price.label}`) : family ? "Buy the Family Pass" : "Buy logins"}
        </button>
      </div>
      {error && (
        <div role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] font-semibold text-destructive">
          <p>{error}</p>
          {apply && (
            <Link href={apply} className="mt-2 inline-flex h-9 items-center rounded-lg bg-foreground px-3 text-[13px] font-bold text-background">
              Apply for the School plan
            </Link>
          )}
        </div>
      )}
      {plan.key === "school" && !error && (
        <p className="mt-2 text-center text-[12px] font-semibold text-muted-foreground">
          New school or institute? <Link href="/licences/apply/" className="text-primary underline">Get checked first</Link>, usually within a working day.
        </p>
      )}
      <p className="mt-3 text-[11px] font-medium leading-snug text-muted-foreground">
        {family ? "Secure payment by Razorpay. Nothing renews automatically. " : ""}One login is one learner. Logins cannot be shared; each learner&rsquo;s name and code are watermarked on every page. You may move a login to a new learner twice a year.
      </p>
    </div>
  );
}

"use client";

/**
 * The tutor's plan page — what they have, what Pro adds, what it costs, and
 * the route where it costs nothing.
 *
 * ## Every list here is read from the contract
 *
 * The free-plan list is `ALWAYS_FREE`. The Pro list is `PLAN_DEFINITIONS.pro.features`.
 * The numbers are `FREE.limits`. The prices are `PRICE`. Nothing is retyped:
 * a comparison table that drifts from the gates is a page that promises one
 * thing and refuses another, and the only way to stop that happening is to
 * make the drawing impossible to draw differently from the rule.
 *
 * `PRO_FEATURE_COPY` is reused from the public pricing module rather than
 * written again. It is a `Record<Feature, …>`, so a new gate breaks the
 * typecheck until somebody writes the sentence a tutor reads about it — and it
 * carries `shipped`, which is what stops this page selling the IA/EE workspace
 * as something a tutor gets today.
 *
 * ## The three controls, and what each one is allowed to claim
 *
 * Subscribe, cancel and resume all run through `../_lib/subscription-actions`.
 * None of them decides anything here: the price comes from `PRICE` and is
 * re-derived server-side, the cancel and resume guards live in their `WHERE`
 * clauses, and this file only chooses which control to paint.
 *
 * Subscribing deliberately stops at "payment received". The term is granted by
 * the Razorpay webhook after it has re-read the order, so a page that printed
 * "You are on Teacher Pro" the moment the sheet closed would be announcing
 * something that has not happened yet — and would be wrong for the payment
 * that fails during capture.
 */

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { Check, Sparkles } from "lucide-react";

import { Panel, Section, tutorButton } from "@/components/tutor";
import { PRO_FEATURE_COPY, rupees } from "@/components/teacher-pro/pricing";
import {
  ALWAYS_FREE,
  BEST_VALUE,
  BILLING_INTERVALS,
  EARNED_PRO_MIN_CLASSES,
  FREE,
  PLAN_DEFINITIONS,
  PRICE,
  RECOMMENDED,
  perMonth,
  savingAgainstShortest,
  type BillingInterval,
  type Feature,
  type Plan,
  type PlanSource,
} from "@/lib/tutor/subscription";

import {
  cancelSubscriptionAction,
  resumeSubscriptionAction,
  startCheckoutAction,
} from "../_lib/subscription-actions";

/**
 * Everything the page knows, resolved on the server.
 *
 * Dates arrive formatted and counts arrive as `number | null`, where `null`
 * means "could not be read" and is never rendered as a zero.
 */
export type PlanView = {
  plan: Plan;
  source: PlanSource | null;
  inGrace: boolean;
  /** Already formatted in the tutor's own zone. */
  renewsOn: string | null;
  endingAt: string | null;
  /** Classes completed in the month that earned the free one. */
  taughtInQualifyingMonth: number | null;
  /** That month's name, e.g. "October". */
  qualifyingMonth: string;
  /** Classes completed so far in the current month. */
  taughtThisMonth: number | null;
  thisMonth: string;
};

const PRO = PLAN_DEFINITIONS.pro;

/** What cancel and resume answer with. Never a throw. */
type ActionAnswer = { ok: true; message: string } | { ok: false; error: string };

const UNREACHABLE = "We could not reach IBGram, so nothing has changed. Please try again.";

/* -------------------------------------------------------------------------- */
/* Razorpay Checkout                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Only the fields this page sends. Razorpay's own typings are not a dependency
 * anywhere in this repo, and the three other checkouts each declare the same
 * shape locally — see `(marketing)/payment/PaymentForm.tsx`.
 */
type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  image?: string;
  prefill?: { name?: string };
  theme?: { color: string };
  handler: () => void;
};

type RazorpayCheckout = new (options: RazorpayOptions) => {
  open: () => void;
  on: (event: string, handler: () => void) => void;
};

/**
 * Checkout.js, fetched when a tutor actually presses Subscribe.
 *
 * Not a `next/script` tag on the page: most tutors open this page to read the
 * prices and never buy, and a tag answers "not loaded yet" by asking them to
 * press the button a second time — which is what the other three checkouts in
 * this repo do. Awaiting the tag here makes the first press the one that works.
 *
 * Resolves `null` rather than rejecting, so the caller has one failure path.
 */
function loadCheckout(): Promise<RazorpayCheckout | null> {
  const found = () => (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay ?? null;
  const already = found();
  if (already) return Promise.resolve(already);

  return new Promise((resolve) => {
    const tag = document.createElement("script");
    tag.src = "https://checkout.razorpay.com/v1/checkout.js";
    tag.async = true;
    tag.onload = () => resolve(found());
    tag.onerror = () => resolve(null);
    document.head.append(tag);
  });
}

/** "1 class", "11 classes". */
function classCount(n: number): string {
  return `${n} ${n === 1 ? "class" : "classes"}`;
}

/**
 * What the free plan gives for each gated capability.
 *
 * Typed as a complete `Record<Feature, …>` on purpose: adding a gate to
 * `Feature` fails the typecheck here until the free side of it is stated. A
 * paywall shipping without its own "and here is what you get without paying"
 * is how a comparison table becomes dishonest by omission. Every number is
 * read from `FREE.limits`.
 */
const FREE_SIDE: Record<Feature, string> = {
  "past-papers": `${FREE.limits.paperPreview} preview questions, never the markscheme`,
  "breakout-rooms": "One room, the whole class together",
  "ia-ee-document": "Not included",
  "unlimited-templates": `${FREE.limits.templates} lesson plans`,
  "unlimited-resources": `${FREE.limits.resources} resources`,
};

/**
 * The one sentence at the top of the page.
 *
 * Exported so it can be asserted directly, and because it is the most
 * load-bearing string on the surface. An earned month says exactly what earned
 * it — "you taught 11 classes in October" — because a specific reason is the
 * difference between a tutor believing the route is real and assuming it is
 * marketing.
 *
 * The count is only named when it actually clears the bar. A row that says
 * "earned" while the count says six is a data problem, and the page must not
 * resolve it by printing a sentence that argues with itself.
 */
export function planSentence(view: PlanView): string {
  if (view.plan === "free") {
    return `You are on the ${FREE.label} plan, and everything you teach with is on it.`;
  }

  if (view.source === "earned") {
    const why =
      view.taughtInQualifyingMonth !== null && view.taughtInQualifyingMonth >= EARNED_PRO_MIN_CLASSES
        ? `you taught ${classCount(view.taughtInQualifyingMonth)} in ${view.qualifyingMonth}`
        : `of the classes you taught in ${view.qualifyingMonth}`;
    return `${PRO.label} is free this month because ${why}. Nothing is being charged, and there is nothing to cancel.`;
  }

  if (view.source === "granted") {
    const until = view.endingAt ?? view.renewsOn;
    return until
      ? `IBGram has put you on ${PRO.label} until ${until}, at no charge.`
      : `IBGram has put you on ${PRO.label}, at no charge and with no end date.`;
  }

  if (view.endingAt) {
    return `${PRO.label} is yours until ${view.endingAt}. You have cancelled, so nothing renews after that — and nothing is taken away before it.`;
  }

  return view.renewsOn ? `You are on ${PRO.label}, paid up to ${view.renewsOn}.` : `You are on ${PRO.label}.`;
}

/** How far through this month's eight. Prose, because a bar cannot say "2 more". */
function earnedProgress(view: PlanView): string | null {
  const taught = view.taughtThisMonth;
  if (taught === null) return null;
  if (taught >= EARNED_PRO_MIN_CLASSES) {
    return `You have taught ${classCount(taught)} in ${view.thisMonth} — enough that next month is free.`;
  }
  const left = EARNED_PRO_MIN_CLASSES - taught;
  return `You have taught ${classCount(taught)} in ${view.thisMonth}. ${left} more and next month is free.`;
}

function Tick({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      <Check aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** A text chip. Text, not a colour, so the mark survives a greyscale print. */
function Chip({ children }: { children: ReactNode }) {
  return (
    <span
      className="rounded-full border px-2 py-0.5 text-[length:var(--ac-text-xs)] font-semibold"
      style={{ borderColor: "var(--ac-navy-500)", color: "var(--ac-navy-700)", background: "var(--ac-navy-50)" }}
    >
      {children}
    </span>
  );
}

/**
 * Cancel, and un-cancel.
 *
 * Offered to a paying tutor only — an earned month is not a subscription and
 * there is nothing to stop; offering "cancel" for it would invite a tutor to
 * cancel a thing they are not paying for.
 *
 * Which of the two controls appears is decided by `endingAt`, because
 * `entitlementOf` sets it exactly when the row is cancelled with time left,
 * and that is the one state `resumeSubscriptionAction` accepts. Nothing here
 * re-derives it.
 */
function CancelControls({ view }: { view: PlanView }) {
  const [answer, setAnswer] = useState<ActionAnswer | null>(null);
  const [pending, start] = useTransition();

  /**
   * Both actions revalidate `/tutor/plan`, so a success usually replaces this
   * whole block with the other control and the sentence at the top of the page
   * changes with it. The line below is what a tutor reads when revalidation
   * has not landed yet; it is never the only record of what happened.
   */
  const note = answer && (
    <p
      role={answer.ok ? "status" : "alert"}
      className="mt-2.5 text-[length:var(--ac-text-sm)] font-semibold"
      style={{ color: answer.ok ? "var(--ac-ok)" : "var(--ac-danger)" }}
    >
      {answer.ok ? answer.message : answer.error}
    </p>
  );

  if (view.endingAt) {
    return (
      <div className="mt-3.5">
        <p className="max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Changed your mind? Undoing the cancellation costs nothing, and the term you have already paid for
          runs to {view.endingAt} either way.
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const got = await resumeSubscriptionAction().catch(() => null);
              setAnswer(got ?? { ok: false, error: UNREACHABLE });
            })
          }
          {...tutorButton("ghost", "mt-2.5")}
        >
          {pending ? "Resuming…" : `Resume ${PRO.label}`}
        </button>
        {note}
      </div>
    );
  }

  return (
    <details className="mt-3.5">
      <summary
        className="inline-flex min-h-9 cursor-pointer list-none items-center text-[length:var(--ac-text-sm)] font-semibold underline underline-offset-2"
        style={{ color: "var(--ac-ink-2)" }}
      >
        Cancel {PRO.label}
      </summary>
      <div className="mt-2 max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        <p>
          You keep {PRO.label} until {view.renewsOn ?? "the end of the term you paid for"}, and nothing is taken away
          before then. Nothing you have made is deleted afterwards either — the free plan simply stops you adding past{" "}
          {FREE.limits.templates} lesson plans and {FREE.limits.resources} resources again.
        </p>
        {/**
         * A form action rather than a bare button, so the reason is read out of
         * the submitted `FormData` and the browser's own `maxLength` stops an
         * essay before the round trip. `reasonSchema` checks it again — a
         * client-side limit is a courtesy, not a boundary.
         */}
        <form
          action={(data: FormData) => {
            const reason = String(data.get("reason") ?? "");
            start(async () => {
              const got = await cancelSubscriptionAction(reason).catch(() => null);
              setAnswer(got ?? { ok: false, error: UNREACHABLE });
            });
          }}
          className="mt-2.5"
        >
          <label className="block">
            <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              Why are you stopping? (optional)
            </span>
            <textarea
              name="reason"
              rows={2}
              maxLength={300}
              className="mt-1.5 block w-full min-w-0 rounded-[var(--ac-radius-sm)] border p-2.5"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
              placeholder="It helps us more than you would think. Leave it blank if you would rather not."
            />
          </label>
          <button type="submit" disabled={pending} {...tutorButton("ghost", "mt-2.5")}>
            {pending ? "Stopping the renewal…" : "Stop it renewing"}
          </button>
        </form>
        {note}
      </div>
    </details>
  );
}

export function PlanDesk({ view }: { view: PlanView }) {
  const [term, setTerm] = useState<BillingInterval>(RECOMMENDED);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [paid, setPaid] = useState(false);
  const [opening, startCheckout] = useTransition();

  const isPro = view.plan === "pro";
  const chosen = PRICE[term];
  const progress = earnedProgress(view);

  /**
   * Open Razorpay on the term the radios have selected.
   *
   * The interval is all that is sent. `startCheckoutAction` looks the price up
   * in `PRICE` server-side and creates the order, so the amount on the sheet
   * is never a number that travelled through this browser — and the order id
   * it returns is the webhook's idempotency key, not a grant.
   */
  function subscribe() {
    setCheckoutError(null);
    startCheckout(async () => {
      const order = await startCheckoutAction(chosen.interval).catch(() => null);
      if (!order) return setCheckoutError("We could not reach IBGram. Nothing has been charged — please try again.");
      if (!order.ok) return setCheckoutError(order.error);

      const Razorpay = await loadCheckout();
      if (!Razorpay) {
        // The order exists at Razorpay and is unpaid, which costs nobody
        // anything: pressing Subscribe again makes a second order, never a
        // second charge, and only a paid one ever reaches the webhook.
        return setCheckoutError("The payment window could not load. Check your connection and press Subscribe again.");
      }

      const sheet = new Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        // Minor units, straight from the server's own order. Nothing recomputes it.
        amount: order.amount,
        currency: order.currency,
        name: "IB Gram",
        description: `${PRO.label} — ${order.label}`,
        image: "/images/logo.png",
        prefill: { name: order.tutorName },
        // Razorpay's modal takes a hex and cannot read our tokens, so this is
        // the brand orange as a widget colour rather than as page text.
        theme: { color: "#f7941d" },
        handler: () => setPaid(true),
      });
      sheet.on("payment.failed", () =>
        setCheckoutError("Razorpay could not take that payment, so nothing has been charged. Try again, or another method."),
      );
      sheet.open();
    });
  }

  return (
    <div className="flex flex-col gap-8">
      {/* ------------------------------------------------------------------ */}
      {/* What you have, in a sentence                                       */}
      {/* ------------------------------------------------------------------ */}
      <Panel>
        <div className="px-4 py-4 md:px-5">
          <p className="text-[17px] font-semibold leading-snug" style={{ color: "var(--ac-ink)" }}>
            {planSentence(view)}
          </p>

          {!isPro && (
            <p className="mt-2 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              {PRO.label} adds the licensed material and the heavier tools. Your teaching, your students and your money
              are not part of it and never will be.
            </p>
          )}

          {view.inGrace && (
            <p
              className="mt-3 rounded-[var(--ac-radius-sm)] border px-3 py-2.5 text-[length:var(--ac-text-sm)]"
              style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
            >
              A payment did not go through. {PRO.label} stays on
              {view.renewsOn ? ` until ${view.renewsOn}` : " for now"}, so nothing is locked in the middle of a lesson,
              and the term carries on as it was once the payment clears.
            </p>
          )}

          {view.source === "paid" && <CancelControls view={view} />}
        </div>
      </Panel>

      {/* ------------------------------------------------------------------ */}
      {/* What stays free — first, because it is the first fear              */}
      {/* ------------------------------------------------------------------ */}
      <Section label="What stays free, forever">
        <Panel>
          <div className="px-4 py-4 md:px-5">
            <p className="max-w-[70ch]" style={{ color: "var(--ac-ink-2)" }}>
              None of this is behind the plan, on a trial window, or counted by seat. It is the whole of what you teach
              with, and it does not change if you never pay IBGram a rupee.
            </p>
            <ul className="mt-4 grid gap-2.5 text-[length:var(--ac-text-sm)] sm:grid-cols-2" style={{ color: "var(--ac-ink)" }}>
              {ALWAYS_FREE.map((item) => (
                <Tick key={item}>{item}</Tick>
              ))}
            </ul>
            <p className="mt-4 max-w-[70ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              That list is not generosity. Attendance, notes, parent reports, earnings and payouts are how you keep a
              student and how IBGram earns its commission — charging you for them would be charging you for the
              privilege of earning us money.
            </p>
          </div>
        </Panel>
      </Section>

      {/* ------------------------------------------------------------------ */}
      {/* The comparison, built from the gates                              */}
      {/* ------------------------------------------------------------------ */}
      <Section label={`What ${PRO.label} adds`}>
        <Panel>
          <ul>
            {PRO.features.map((feature, index) => {
              const copy = PRO_FEATURE_COPY[feature];
              return (
                <li
                  key={feature}
                  className={index > 0 ? "border-t" : ""}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <div className="px-4 py-3.5 md:px-5">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {copy.name}
                      </span>
                      {!copy.shipped && <Chip>Being built</Chip>}
                    </div>
                    <p className="mt-1 max-w-[70ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      {copy.detail}
                    </p>
                    <dl className="mt-2.5 grid gap-x-6 gap-y-1 text-[length:var(--ac-text-sm)] sm:grid-cols-2">
                      <div className="flex gap-2">
                        <dt className="shrink-0 font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                          {FREE.label}:
                        </dt>
                        <dd style={{ color: "var(--ac-ink-2)" }}>{FREE_SIDE[feature]}</dd>
                      </div>
                      <div className="flex gap-2">
                        <dt className="shrink-0 font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                          {PRO.label}:
                        </dt>
                        <dd style={{ color: "var(--ac-ink)" }}>{copy.shipped ? "Included" : "Included once it ships"}</dd>
                      </div>
                    </dl>
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      </Section>

      {/* ------------------------------------------------------------------ */}
      {/* The two routes, side by side and the same size                     */}
      {/* ------------------------------------------------------------------ */}
      <Section label={`Three terms, or teach ${EARNED_PRO_MIN_CLASSES} classes`}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel>
            <div className="flex h-full flex-col px-4 py-4 md:px-5">
              <h3 className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                Buy a term
              </h3>
              <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                Paid once, up front. There is no monthly plan — {PRICE.half.label} is the shortest term, and every
                saving below is measured against its rate rather than an invented list price.
              </p>

              <fieldset className="mt-3.5 min-w-0">
                <legend className="sr-only">Pick a term</legend>
                <div className="flex flex-col gap-2">
                  {BILLING_INTERVALS.map((interval) => {
                    const price = PRICE[interval];
                    const saving = savingAgainstShortest(interval);
                    const picked = interval === term;
                    return (
                      <label
                        key={interval}
                        className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
                        style={{
                          borderColor: picked ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                          background: picked ? "var(--ac-navy-50)" : "var(--ac-surface)",
                        }}
                      >
                        <input
                          type="radio"
                          name="plan-term"
                          value={interval}
                          checked={picked}
                          onChange={() => {
                            setTerm(interval);
                            setCheckoutError(null);
                          }}
                          className="mt-1 size-4 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                              {price.label}
                            </span>
                            <span className="ac-num font-semibold" style={{ color: "var(--ac-ink)" }}>
                              {rupees(price.amount)}
                            </span>
                            {interval === RECOMMENDED && <Chip>Most tutors pick this</Chip>}
                            {interval === BEST_VALUE && <Chip>Lowest per month</Chip>}
                          </span>
                          <span
                            className="mt-0.5 block text-[length:var(--ac-text-sm)]"
                            style={{ color: "var(--ac-ink-2)" }}
                          >
                            <span className="ac-num">{rupees(perMonth(interval))}</span> a month
                            {saving > 0 ? (
                              <>
                                {" · "}
                                <span className="ac-num">{rupees(saving)}</span> less than the {PRICE.half.label} rate
                                over {price.months} months
                              </>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {/*
                A Pro tutor sees the prices — they are useful to a tutor on an
                earned month deciding whether to buy a term — but never a second
                buy button. One live purchase control on a page, or none.
              */}
              <div className="mt-4">
                {isPro ? (
                  <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    You already have {PRO.label}, so there is nothing to buy here. The terms are listed in case you want
                    one later.
                  </p>
                ) : paid ? (
                  /**
                   * The sheet closed on a successful payment. It does NOT say
                   * "you are on Teacher Pro": the term is written by the
                   * webhook after it re-reads the order from Razorpay, so
                   * claiming the plan here would be announcing a grant that has
                   * not happened and that a failed capture never will.
                   */
                  <div role="status">
                    <p className="font-semibold" style={{ color: "var(--ac-ok)" }}>
                      Payment received — thank you.
                    </p>
                    <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      {PRO.label} switches on as soon as Razorpay confirms the payment to IBGram, which is usually a few
                      seconds. Nothing else is needed from you, and your receipt comes from Razorpay by email.
                    </p>
                    {/* A full reload rather than a router refresh: the row is
                        written by a webhook on another request, so what has to
                        be re-read is the server render, not this component. */}
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      {...tutorButton("primary", "mt-2.5")}
                    >
                      Reload this page
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={opening}
                      onClick={subscribe}
                      {...tutorButton("primary", "w-full")}
                    >
                      {opening ? (
                        "Opening secure checkout…"
                      ) : (
                        <>
                          Subscribe — {chosen.label}, <span className="ac-num">{rupees(chosen.amount)}</span>
                        </>
                      )}
                    </button>
                    <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      Paid once, by card, UPI or netbanking through Razorpay. IBGram never sees your card details, and
                      there is no card left on file to renew against — a term that ends is a term you choose to buy
                      again.
                    </p>
                    {/* On the thing that failed, and it stays until it is
                        fixed. A payment failure is never a toast. */}
                    {checkoutError && (
                      <p
                        role="alert"
                        className="mt-2 rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
                        style={{ borderColor: "var(--ac-danger)", background: "var(--ac-surface-2)", color: "var(--ac-danger)" }}
                      >
                        {checkoutError}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          </Panel>

          <Panel>
            <div className="flex h-full flex-col px-4 py-4 md:px-5">
              <h3 className="flex flex-wrap items-center gap-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                <Sparkles aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
                Teach {EARNED_PRO_MIN_CLASSES} classes and pay nothing
              </h3>
              <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                Nothing to claim and nothing to apply for. At the start of each month IBGram counts the paid classes you
                taught in the one before; at {EARNED_PRO_MIN_CLASSES} or more, {PRO.label} is on your account for that
                month. A tutor who teaches regularly can expect never to pay for this.
              </p>

              {progress && (
                <p
                  className="mt-3.5 rounded-[var(--ac-radius-sm)] border px-3 py-2.5 font-semibold"
                  style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)", color: "var(--ac-ink)" }}
                >
                  {progress}
                </p>
              )}

              <ul
                className="mt-3.5 flex flex-col gap-2.5 text-[length:var(--ac-text-sm)]"
                style={{ color: "var(--ac-ink-2)" }}
              >
                <Tick>Fall below it and you are back on {FREE.label} — which is still the whole teaching set.</Tick>
                <Tick>
                  Already bought a term and then earned a month? The month is added to the end of your term rather than
                  swallowed by it.
                </Tick>
                <Tick>Nothing to cancel if you stop qualifying, and no card on file to forget about.</Tick>
              </ul>

              <div className="mt-auto pt-4">
                <Link href="/tutor/schedule" {...tutorButton("ghost")}>
                  See my classes
                </Link>
              </div>
            </div>
          </Panel>
        </div>
      </Section>
    </div>
  );
}

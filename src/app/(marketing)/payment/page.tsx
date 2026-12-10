import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, ChevronRight, Clock, XCircle, type LucideIcon } from "lucide-react";
import { Invoice } from "@/components/payment/Invoice";
import { InvoiceDownloadButton } from "@/components/payment/InvoiceDownloadButton";
import {
  formatExact,
  fulfilPackage,
  loadCheckoutTutor,
  type CheckoutTutor,
} from "@/lib/booking/checkout-loader";
import { hasUsableRate, planById, quoteAllPlans, quotePlan } from "@/lib/booking/plans";
import { ORDER_ID_RE, lastFailureReason, syncPayment } from "@/lib/razorpay";
import { CheckoutError } from "@/lib/student/checkout";
import { CONTACT } from "@/lib/contact";
import { prisma } from "@/lib/db";
import { PaymentForm } from "./PaymentForm";
import { getServerUser } from "@/lib/auth/server";
import { dashboardPathForUser } from "@/lib/auth/types";
import { convertPrice, ratedCurrencies } from "@/lib/booking/currency-rates";
import { CurrencyChooser } from "./CurrencyChooser";
import { FreeAmountForm } from "./FreeAmountForm";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

const PAYMENT_TITLE = "Pay for IB & IGCSE Tutoring Online";
const PAYMENT_DESCRIPTION =
  "Pay your IB Gram tutoring fee securely online in INR, USD or your own currency. Choose a lesson plan priced from your tutor's rate or settle an agreed amount.";

/**
 * Indexable, with every variant pointing at the bare URL.
 *
 * This page was `noindex, nofollow`, and it is linked from the footer of every
 * page and, as `?tutor=<slug>&plan=<id>`, six times from every tutor profile.
 * That is the whole of Search Console's "Excluded by 'noindex' tag" bucket:
 * 657 URLs, all of them this one page. The tag is gone and the `?tutor=`,
 * `?plan=` and `?cur=` variants carry a canonical to `/payment/`, so Google
 * folds them into one indexed URL instead of reporting each as excluded.
 *
 * The one state that stays out of the index is `?order_id=`: it prints a
 * customer's name and invoice, and nothing links to it.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ order_id?: string | string[] }>;
}): Promise<Metadata> {
  const isReceipt = Boolean(first((await searchParams).order_id));
  return withGscKeywords<Metadata>({
    title: isReceipt ? "Payment status" : PAYMENT_TITLE,
    description: PAYMENT_DESCRIPTION,
    alternates: { canonical: "/payment/" },
    robots: isReceipt ? { index: false, follow: false } : { index: true, follow: true },
    openGraph: {
      type: "website",
      url: "/payment/",
      title: PAYMENT_TITLE,
      description: PAYMENT_DESCRIPTION,
      siteName: "IB Gram",
    },
    twitter: { card: "summary", title: PAYMENT_TITLE, description: PAYMENT_DESCRIPTION },
  });
}

/**
 * `/payment` — a checkout, not a donation form.
 *
 * What used to be here said "Enter any amount in INR, USD or your own
 * currency" over a free-text box. The price is now derived: this tutor's rate
 * times the plan's lessons, through `quotePlan()`, and it is not editable.
 * `src/lib/booking/plans.ts` is the only thing that decides what a package
 * costs.
 *
 * Four states, and every one of them says which it is:
 * - no tutor named — the tutors who can be booked, because the footer links here;
 * - a tutor with no plan — their plans, never a silent default to the cheapest;
 * - a tutor and a plan — the quote and the form;
 * - `order_id` — the result, re-read from Razorpay.
 */
export default async function PaymentPage({
  searchParams,
}: {
  searchParams: Promise<{
    order_id?: string | string[];
    tutor?: string | string[];
    plan?: string | string[];
    /** The currency the buyer wants to pay in. See `CurrencyPicker` below. */
    cur?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const orderId = first(params.order_id);

  return (
    <div className="container mx-auto max-w-6xl px-4 py-10 md:py-16 print:p-0">
      {orderId ? (
        <PaymentResult orderId={orderId} />
      ) : (
        <PaymentStart tutorRef={first(params.tutor)} planRef={first(params.plan)} curRef={first(params.cur)} />
      )}
    </div>
  );
}

function first(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return single?.trim() || undefined;
}

function sessionWord(count: number) {
  return count === 1 ? "lesson" : "lessons";
}

/* -------------------------------------------------------------------------- */
/* Start                                                                      */
/* -------------------------------------------------------------------------- */

async function PaymentStart({ tutorRef, planRef, curRef }: { tutorRef?: string; planRef?: string; curRef?: string }) {
  /**
   * Three doors, and the URL picks one.
   *
   *   /payment/                 -> the open-amount form. Somebody settling an
   *                                agreed figure, which no plan can express.
   *   /payment/?tutor=X         -> that tutor's plans, priced from their rate.
   *   /payment/?tutor=X&plan=Y  -> one plan, quoted, amount not editable.
   *   /payment/?tutor=X&plan=open -> the open-amount form with X selected.
   *
   * The bare URL used to show a list of bookable tutors. That was wrong for
   * the person who actually arrives there — they are not starting a purchase,
   * they are paying something already arranged, and a chooser left them with
   * no way to do it.
   */
  if (!tutorRef) return <OpenAmountPayment />;
  // "Direct payment" on a tutor's profile: the open-amount form, tutor picked.
  if (planRef === "open") return <OpenAmountPayment tutorRef={tutorRef} />;

  const tutor = await loadCheckoutTutor(tutorRef);

  if (!tutor) {
    return (
      <Refusal
        title="We could not find that tutor"
        text="The link may be old, or the profile may have been taken down. Pick a tutor from the tutors page and the payment page will open with their plans."
      />
    );
  }

  /**
   * No rate, no sale. Said plainly rather than quoting zero or a platform
   * average: a parent who pays an averaged price for a tutor who charges more
   * is a refund, and a tutor sold below their rate is a tutor who leaves.
   */
  if (!hasUsableRate(tutor)) {
    return (
      <Refusal
        title={`${tutor.displayName} has no published rate yet`}
        text="We cannot take a payment for lessons we cannot price. Message us and we will confirm their rate in writing, or choose another tutor."
      />
    );
  }

  // The page's clock, read once, here. Nothing below reads it.
  const now = new Date();
  const plan = planRef ? planById(planRef) : null;

  // A free demo is not sold, and an unknown plan id is not a reason to pick
  // one for somebody. Either way: the chooser, with the reason above it.
  if (!plan || plan.free) {
    return (
      <PlanChooser
        tutor={tutor}
        now={now}
        notice={
          planRef && !plan
            ? "That plan is not one we sell any more, so nothing has been selected. Choose one below."
            : planRef && plan?.free
              ? "The free demo is not paid for — book it from the tutor's profile. The paid plans are below."
              : null
        }
      />
    );
  }

  let quote;
  try {
    quote = quotePlan(tutor, plan, now);
  } catch (error) {
    // A rate the currency cannot express, for instance. A data problem, and
    // the honest response is the same as no rate at all.
    if (error instanceof CheckoutError) {
      return <Refusal title={`${tutor.displayName} cannot be booked online yet`} text={error.message} />;
    }
    throw error;
  }

  const { quote: sum } = quote;

  /**
   * The buyer's currency, as a guide only.
   *
   * 29 of the published tutors are priced in USD and 80 in INR, so "the
   * price" already depends on who you are looking at. A parent in Dubai
   * reading a four-figure rupee total has to go and find a converter before
   * they can judge whether it is expensive — and that is a step at which
   * people simply stop.
   *
   * But the order and the Payment are created in the TUTOR's currency (the
   * checkout route takes no currency, and a second currency would stop that
   * tutor's payout statement). So the total, the per-lesson figure and the
   * Pay button stay in that currency, and the conversion is shown beside it
   * as "≈", never as the charge. Printing a converted figure as "what you
   * will be charged" while the card is billed in rupees is the cross-border
   * complaint this page used to cause.
   *
   * `convertPrice` returns null when no stored rate covers the pair. Then
   * nothing is converted, which the picker says plainly.
   */
  const offered = await ratedCurrencies();
  const asked = (curRef ?? "").trim().toUpperCase();
  // Only a currency we can actually quote. Anything else falls back to the
  // tutor's own rather than silently showing an unconverted number under the
  // wrong flag.
  const wanted = asked && offered.includes(asked) ? asked : sum.currency;
  const converted =
    wanted === sum.currency
      ? null
      : await convertPrice({ amount: sum.total, from: sum.currency, to: wanted, on: now });

  const charged = formatExact(sum.total, sum.currency);

  return (
    <>
      <header className="mb-8 md:mb-10">
        <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Checkout</p>
        <h1 className="mt-1 text-3xl font-black tracking-tight md:text-4xl lg:text-5xl">{plan.name}</h1>
        <p className="mt-2 text-muted-foreground">
          with <span className="font-semibold text-foreground">{tutor.displayName}</span>
          {tutor.city ? ` · ${tutor.city}` : ""}
        </p>
      </header>

      {/**
        * Two columns above 1024px: what you are buying on the right, who you
        * are on the left. One column below, with the PRICE FIRST — a parent on
        * a phone should not have to scroll past four fields to find out what
        * this costs, and `order-last` on desktop flips it back without
        * changing the reading order for a screen reader.
        */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:gap-8">
      <section
        aria-label="What you are paying for"
        className="rounded-3xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(16,24,40,0.04),0_16px_40px_-16px_rgba(16,24,40,0.14)] sm:p-8 lg:order-last lg:sticky lg:top-24"
      >
        <p className="text-sm text-muted-foreground">{plan.summary}</p>

        <dl className="mt-5 space-y-2.5 text-sm">
          <Line label={`${plan.sessions} ${sessionWord(plan.sessions)}`} value={formatExact(sum.subtotal, sum.currency)} />
          {sum.applied.map((line) => (
            <Line
              key={line.label}
              label={line.label}
              value={`− ${formatExact(line.amount, sum.currency)}`}
              muted
            />
          ))}
          <Line label={`Valid for ${plan.validDays} days from today`} value="" muted />
        </dl>

        <div className="mt-5 flex min-w-0 flex-wrap items-end justify-between gap-x-4 gap-y-1 border-t border-border pt-5">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Total</p>
            <p className="text-2xl font-black tabular-nums md:text-3xl">{charged}</p>
          </div>
          <p className="min-w-0 text-sm text-muted-foreground tabular-nums">
            {formatExact(quote.perSession, sum.currency)} a lesson
          </p>
        </div>

        {/**
          * See it in your own currency.
          *
          * The chooser writes `?cur=` and the SERVER re-renders with an
          * approximate conversion from a stored rate. The charge itself stays
          * in the tutor's currency, above.
          */}
        <div className="mt-5 border-t border-border pt-5">
          <p className="mb-2.5 text-[11px] font-black uppercase tracking-[0.14em] text-muted-foreground">
            See it in your currency
          </p>
          <div className="max-w-full">
            <CurrencyChooser
              value={converted?.currency ?? sum.currency}
              currencies={offered}
              hrefBase={`/payment/?tutor=${encodeURIComponent(tutor.slug)}&plan=${encodeURIComponent(plan.id)}`}
            />
          </div>

          {converted ? (
            /**
             * An approximation, and said to be one: the card is charged in the
             * tutor's currency and the bank converts at its own rate. The rate
             * and its DATE are shown, because `FxRate` is refreshed by a script
             * rather than per render, so a quote can be days old.
             */
            <div className="mt-3 space-y-1">
              <p className="text-xs font-semibold text-foreground">
                ≈ {formatExact(converted.amount, converted.currency)}. You are charged {charged}, in{" "}
                {tutor.displayName}&rsquo;s currency; your bank converts it at its own rate.
              </p>
              <p className="text-xs text-muted-foreground">
                {converted.rateText} · rate from {converted.asOf.toISOString().slice(0, 10)}
                {converted.approximate ? " (nearest available)" : ""}
              </p>
            </div>
          ) : wanted !== sum.currency ? (
            <p className="mt-3 text-xs font-semibold text-foreground">
              We have no exchange rate for {wanted} today, so this stays in {sum.currency}. Nothing is
              estimated — the figure above is what will be charged.
            </p>
          ) : null}
        </div>

        <p className="mt-4 text-xs text-muted-foreground">
          This is the amount charged — it is worked out from {tutor.displayName}&rsquo;s own rate and cannot be
          edited.{" "}
          <Link href={`/payment/?tutor=${encodeURIComponent(tutor.slug)}`} className="font-semibold text-primary hover:underline">
            See the other plans
          </Link>
        </p>
      </section>

      <PaymentForm
        tutorSlug={tutor.slug}
        tutorName={tutor.displayName}
        planId={plan.id}
        planName={plan.name}
        sessions={plan.sessions}
        amountLabel={charged}
        subjects={tutor.subjects.map((subject) => subject.name)}
        prefill={await checkoutPrefill()}
      />
      </div>
    </>
  );
}

function Line({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4">
      <dt className={`min-w-0 ${muted ? "text-muted-foreground" : ""}`}>{label}</dt>
      <dd className={`shrink-0 font-semibold tabular-nums ${muted ? "text-muted-foreground" : ""}`}>{value}</dd>
    </div>
  );
}

/* ----------------------------------------------------------- plan chooser */

/**
 * Every paid plan for this tutor, cheapest first — `quoteAllPlans` on their
 * real rate. Never a default selection: a checkout that preselects the
 * cheapest plan has chosen for the parent, and a checkout that preselects the
 * dearest has done something worse.
 */
function PlanChooser({ tutor, now, notice }: { tutor: CheckoutTutor; now: Date; notice: string | null }) {
  let quotes;
  try {
    quotes = quoteAllPlans(tutor, now);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return <Refusal title={`${tutor.displayName} cannot be booked online yet`} text={error.message} />;
    }
    throw error;
  }

  if (quotes.length === 0) {
    return (
      <Refusal
        title={`${tutor.displayName} has no published rate yet`}
        text="We cannot take a payment for lessons we cannot price. Message us and we will confirm their rate in writing, or choose another tutor."
      />
    );
  }

  return (
    <>
      <header className="mb-6 md:mb-8">
        <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Choose a plan</p>
        <h1 className="mt-1 text-3xl font-black tracking-tight md:text-4xl">{tutor.displayName}</h1>
        <p className="mt-2 text-muted-foreground">
          {tutor.city ? `${tutor.city} · ` : ""}Priced from their own hourly rate. Longer plans cost less a lesson.
        </p>
      </header>

      {notice && (
        <p role="status" className="mb-5 rounded-2xl border border-border bg-muted/50 px-4 py-3 text-sm font-semibold">
          {notice}
        </p>
      )}

      <ul className="space-y-3">
        {quotes.map(({ plan, quote, perSession }) => (
          <li key={plan.id}>
            <Link
              href={`/payment/?tutor=${encodeURIComponent(tutor.slug)}&plan=${plan.id}`}
              className="flex min-h-[44px] min-w-0 items-center gap-4 rounded-3xl border border-border bg-card p-5 shadow-sm transition hover:border-primary focus-visible:border-primary sm:p-6"
            >
              <div className="min-w-0 flex-1">
                <p className="font-black">{plan.name}</p>
                <p className="mt-1 text-sm text-muted-foreground">{plan.summary}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Valid {plan.validDays} days
                  {quote.applied.length > 0 ? ` · ${quote.applied.map((line) => line.label).join(", ")}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-black tabular-nums">{formatExact(quote.total, quote.currency)}</p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {formatExact(perSession, quote.currency)} a lesson
                </p>
              </div>
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-sm text-muted-foreground">
        Not sure yet?{" "}
        <Link href={`/tutor-profile/${encodeURIComponent(tutor.slug)}/`} className="font-semibold text-primary hover:underline">
          Read {tutor.displayName}&rsquo;s profile
        </Link>{" "}
        or{" "}
        <Link href="/tutors/" className="font-semibold text-primary hover:underline">
          compare other tutors
        </Link>
        .
      </p>
    </>
  );
}

/* ------------------------------------------------- the open-amount form */

/**
 * `/payment` with nothing in the URL — the footer link and the nav land here.
 *
 * This is the ORIGINAL "Make a payment" form, and restoring it was a
 * deliberate correction. It had been replaced by a list of bookable tutors,
 * which is the wrong answer for the person who arrives at this URL: they are
 * almost never starting a new purchase. They are settling something already
 * agreed — a fee discussed on a call, a part payment, a month priced
 * differently from any plan. A four-plan catalogue cannot express those, so
 * sending them to a chooser means they cannot pay at all.
 *
 * Buying lessons is the OTHER path, and it is reached from a tutor's profile:
 * `/payment/?tutor=&plan=` quotes from that tutor's own rate and the amount is
 * not editable, because a new purchase must never ask a parent to invent a
 * number. Both now exist and the URL decides which one you get.
 *
 * `?tutor=` preselects, so "Make Payment" on a profile still works.
 */
async function OpenAmountPayment({ tutorRef }: { tutorRef?: string }) {
  const tutors = await prisma.tutor
    .findMany({
      where: { deletedAt: null, status: "active", approved: true },
      orderBy: { displayName: "asc" },
      select: { id: true, slug: true, displayName: true },
    })
    .catch(() => []);

  const preselected = tutorRef
    ? tutors.find((row) => row.id === tutorRef || row.slug === tutorRef)
    : undefined;

  return (
    <>
      <header className="mb-8 md:mb-10">
        <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Payment</p>
        <h1 className="mt-1 text-3xl font-black tracking-tight md:text-4xl lg:text-5xl">Make a payment</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">
          {preselected
            ? `Paying for sessions with ${preselected.displayName}. Enter any amount in INR, USD or your own currency.`
            : "For a fee you have already agreed with your tutor. Enter any amount and pay in INR, USD or your own currency."}
        </p>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,21rem)] lg:gap-8">
        <FreeAmountForm
          tutors={tutors.map((row) => ({ id: row.id, name: row.displayName }))}
          defaultTutorId={preselected?.id}
        />

        {/**
          * The column that was empty white space.
          *
          * Somebody on this page is about to send money to a company they may
          * have spoken to once. The three things they want to know are what
          * happens next, that the card details are not ours to lose, and that
          * there is a cheaper, clearer route if they are actually buying
          * lessons rather than settling a bill.
          */}
        <aside className="space-y-4 lg:sticky lg:top-24">
          <div className="rounded-3xl border border-border bg-card p-6">
            <h2 className="text-sm font-black uppercase tracking-[0.14em] text-muted-foreground">
              After you pay
            </h2>
            <ul className="mt-3 space-y-3 text-sm">
              {[
                ["A receipt, straight away", "Emailed to the address above, with a reference you can quote."],
                ["Your tutor is told", "So the lessons you have agreed can be scheduled."],
                ["It appears in your account", "Under Payments, with the invoice, for as long as the account exists."],
              ].map(([title, detail]) => (
                <li key={title} className="flex min-w-0 gap-2.5">
                  <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="min-w-0">
                    <span className="font-bold text-foreground">{title}.</span>{" "}
                    <span className="text-muted-foreground">{detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-3xl border border-primary/20 bg-primary/[0.04] p-6">
            <h2 className="text-sm font-black text-foreground">Buying a block of lessons?</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Then you should not be typing a figure at all. Pick a tutor and choose a plan — the price is
              worked out from their own rate, and longer blocks cost less per lesson.
            </p>
            <Link
              href="/tutors/"
              className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-primary bg-background px-4 text-sm font-bold text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
            >
              See tutors and plans
            </Link>
          </div>
        </aside>
      </div>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Refusal                                                                    */
/* -------------------------------------------------------------------------- */

/** An honest dead end, with the way out of it. */
function Refusal({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-3xl border border-border bg-card p-6 text-center shadow-sm sm:p-8">
      <XCircle className="mx-auto size-10 text-rose-600" aria-hidden />
      <h1 className="mt-4 text-2xl font-black">{title}</h1>
      <p className="mx-auto mt-2 max-w-prose text-muted-foreground">{text}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Link
          href="/tutors/"
          className="inline-flex h-12 min-w-0 items-center rounded-xl bg-primary px-6 font-bold text-primary-foreground"
        >
          Find a tutor
        </Link>
        <a
          href={`mailto:${CONTACT.email}?subject=Tutoring%20package`}
          className="inline-flex h-12 min-w-0 items-center rounded-xl border border-border px-6 font-bold"
        >
          Message us
        </a>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Result                                                                     */
/* -------------------------------------------------------------------------- */

async function PaymentResult({ orderId }: { orderId: string }) {
  // Status is re-checked with Razorpay server-side; the checkout callback alone is never trusted.
  // If Razorpay is unreachable, fall back to what the DB already knows.
  const payment = ORDER_ID_RE.test(orderId)
    ? await syncPayment(orderId).catch(() =>
        prisma.payment.findUnique({ where: { orderId } }).catch(() => null),
      )
    : null;

  if (!payment) {
    return (
      <Status
        icon={XCircle}
        tone="text-rose-600"
        title="Payment not found"
        orderId={orderId}
        text="We could not find this payment. If money was deducted, contact us with the order ID below."
      />
    );
  }

  if (payment.status === "paid") {
    /**
     * The package, after the money.
     *
     * `syncPayment` above has just marked the row paid and linked it to an
     * account; this turns it into the thing that was bought. Idempotent and
     * safe to run on every refresh — the webhook calls the same function, and
     * whichever arrives first does the work.
     */
    const fulfilment = await fulfilPackage(orderId).catch(() => null);
    const viewer = await signedInViewer();

    return (
      <>
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <CheckCircle2 className="size-12 text-emerald-600" aria-hidden />
          <h1 className="text-2xl font-black md:text-3xl">Payment successful</h1>
          <p className="text-muted-foreground">
            Thank you, {payment.customerName}. Your invoice is ready to download.
          </p>
          {fulfilment?.state === "package" ? (
            <p className="max-w-prose font-semibold">
              {fulfilment.sessions} {sessionWord(fulfilment.sessions)}
              {fulfilment.subject ? ` of ${fulfilment.subject}` : ""} are on your account
              {payment.tutorName ? ` with ${payment.tutorName}` : ""}
              {fulfilment.expiresAt ? `, to use by ${isoDate(fulfilment.expiresAt)}` : ""}.
            </p>
          ) : fulfilment?.state === "none" && fulfilment.planless ? (
            // An open-amount payment bought no plan, so no lessons are coming
            // and the page must not promise any.
            <p className="max-w-prose text-sm text-muted-foreground">Your payment is recorded.</p>
          ) : fulfilment?.state === "none" && fulfilment.consent ? (
            /**
             * The §S6 consent gate held the package back, and `reason` is
             * written for the person reading this. Saying "refresh in a minute"
             * here would be a trap: nothing arrives until a parent agrees, and
             * the sentence says where to do it.
             */
            <p className="max-w-prose text-sm font-semibold">{fulfilment.reason}</p>
          ) : (
            /**
             * Never a made-up session count. When the package could not be
             * written yet — a first-time payer whose account is still being
             * created, or a gateway we could not read the plan back from —
             * this says what IS true: the money arrived and is recorded.
             */
            <p className="max-w-prose text-sm text-muted-foreground">
              Your payment is recorded. The lessons are added to your account as soon as it is confirmed —
              refresh this page in a minute, or contact us with the order ID if it has not appeared.
            </p>
          )}
          <InvoiceDownloadButton fileName={`IBGram-Invoice-${payment.orderId}`} />
        </div>
        <Invoice payment={payment} />
        <p className="mt-6 text-center print:hidden">
          <Link href="/payment/" className="text-sm font-bold text-primary hover:underline">
            Buy another package
          </Link>
          {viewer ? (
            <>
              {" · "}
              <Link href={dashboardPathForUser(viewer)} className="text-sm font-bold text-primary hover:underline">
                Back to my dashboard
              </Link>
            </>
          ) : null}
        </p>
      </>
    );
  }

  if (payment.status === "pending") {
    return (
      <Status
        icon={Clock}
        tone="text-amber-600"
        title="Payment pending"
        orderId={orderId}
        text="We have not received confirmation yet. If you completed the payment, refresh this page in a minute."
        actionHref={`/payment/?order_id=${orderId}`}
        actionLabel="Refresh status"
      />
    );
  }

  const reason = await lastFailureReason(orderId).catch(() => null);
  return (
    <Status
      icon={XCircle}
      tone="text-rose-600"
      title="Payment not completed"
      orderId={orderId}
      text={reason ? `${reason} Nothing has been charged — please try again.` : "The payment failed or was cancelled. Nothing has been charged — please try again."}
      actionHref={retryHref(payment)}
    />
  );
}

/** The signed-in account, or null. A public page never fails because auth is down. */
function signedInViewer() {
  return getServerUser().catch(() => null);
}

/**
 * The signed-in account's name and login email, so the package lands on the
 * right account. Still editable: a parent may be paying for a child.
 */
async function checkoutPrefill(): Promise<{ name?: string; email?: string } | undefined> {
  const user = await signedInViewer();
  if (!user) return undefined;
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return { name: name || undefined, email: user.email };
}

/** Back to the same tutor's plans, not to a blank page. */
function retryHref(payment: { tutorId: string | null }): string {
  return payment.tutorId ? `/payment/?tutor=${encodeURIComponent(payment.tutorId)}` : "/payment/";
}

/**
 * A date, not a time, and formatted in UTC on purpose.
 *
 * An expiry rendered in the server's zone during SSR and the browser's on
 * hydration is a mismatch waiting for a package bought near midnight. The day
 * itself is what a parent needs.
 */
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function Status({
  icon: Icon,
  tone,
  title,
  text,
  orderId,
  actionHref = "/payment/",
  actionLabel = "Try again",
}: {
  icon: LucideIcon;
  tone: string;
  title: string;
  text: string;
  orderId: string;
  actionHref?: string;
  actionLabel?: string;
}) {
  return (
    <div className="rounded-3xl border border-border bg-card p-6 text-center shadow-sm sm:p-8">
      <Icon className={`mx-auto size-12 ${tone}`} aria-hidden />
      <h1 className="mt-4 text-2xl font-black">{title}</h1>
      <p className="mx-auto mt-2 max-w-prose text-muted-foreground">{text}</p>
      <p className="mt-3 break-all text-xs text-muted-foreground">Order ID: {orderId}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <a
          href={actionHref}
          className="inline-flex h-12 min-w-0 items-center rounded-xl bg-primary px-6 font-bold text-primary-foreground"
        >
          {actionLabel}
        </a>
        <a
          href={`mailto:${CONTACT.email}?subject=Payment%20${orderId}`}
          className="inline-flex h-12 min-w-0 items-center rounded-xl border border-border px-6 font-bold"
        >
          Contact support
        </a>
      </div>
    </div>
  );
}

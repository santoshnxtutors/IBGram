"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useMemo, useState } from "react";

import { InlineError, Money, StatusDot, Toast, studentButton } from "@/components/student";
import { refundEligibility, type RefundPolicy } from "@/lib/student/checkout";
import { viewerTimeZone } from "@/lib/student/timezone";

import { requestPackageRefund, startPackageRenewal } from "../actions";

/**
 * The two controls that live on a package card: *Renew* and *Ask for a
 * refund* (studentplan.md Phase S5).
 *
 * One client component for both, because they are the only two things on this
 * page that need state and they sit in the same card. Everything else on
 * Payments stays a server component reading the database directly.
 *
 * It imports `src/lib/student/checkout.ts` by value, which is safe and
 * deliberate: that module has no `server-only`, no Prisma and no gateway, so
 * the refundable figure a student reads here comes out of the SAME function
 * `requestPackageRefund` re-runs on the server to write the record. There is
 * no second derivation to drift from the first.
 */

type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  image?: string;
  prefill?: { name?: string; email?: string; contact?: string };
  handler: () => void;
  modal?: { ondismiss?: () => void };
};

type RazorpayCheckout = new (options: RazorpayOptions) => {
  open: () => void;
  on: (event: string, handler: () => void) => void;
};

export type PackageForActions = {
  id: string;
  subject: string;
  sessionsTotal: number;
  sessionsUsed: number;
  /** The `Decimal(12,2)` column, already `.toString()`d by the loader. */
  ratePerSession: string;
  currency: string;
  status: string;
  /** ISO, so nothing depends on how a `Date` crosses the boundary. */
  startsAt: string;
};

export type RenewalQuote = {
  /** Exact, at the currency's scale. The figure the gateway will charge. */
  total: string;
  currency: string;
  sessions: number;
};

export type OpenRefundRequest = {
  /**
   * Pre-formatted by the page, for the reason every object in
   * `@/components/student` takes its date that way: a date formatted in here
   * is formatted in the server's zone during SSR and the browser's on
   * hydration, which is a mismatch waiting for a request made near midnight.
   */
  requestedLabel: string | null;
  answered: boolean;
  closed: boolean;
  /**
   * The approval queue's verdict, worded by the page from `Refund.status`
   * ("Refund requested — waiting for approval", "Refunded", ...). Absent while
   * there is only the written request.
   */
  refundLabel?: string | null;
  refundTone?: "ok" | "warn" | "danger" | "idle";
};

/* ------------------------------------------------------------------ renew */

/**
 * Razorpay Checkout, opened over the dashboard — S5's "no bounce to a
 * marketing page".
 *
 * The amount is never sent from here. `startPackageRenewal` re-derives it
 * from the package row with the same `packageQuote` that produced the figure
 * printed on this button, so what the student reads and what the gateway is
 * handed are one number from one call.
 *
 * Whether it succeeds, fails or is dismissed, the browser lands on
 * `/payment/?order_id=…`, which re-reads the real status from Razorpay. The
 * checkout callback is never trusted on its own — that page is the same one
 * the public checkout uses, so the ledger entry, the receipt email and the
 * attribution all happen exactly once, in the code that already does them.
 */
export function RenewButton({
  pkg,
  quote,
  emphasis,
}: {
  pkg: PackageForActions;
  quote: RenewalQuote;
  emphasis: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function renew() {
    setBusy(true);
    setError(null);

    const result = await startPackageRenewal(pkg.id).catch(() => null);
    if (!result) {
      setError("We could not reach our server. Nothing has been charged — please try again.");
      setBusy(false);
      return;
    }
    if (!result.ok) {
      setError(result.error);
      setBusy(false);
      return;
    }

    const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
    if (!Razorpay) {
      // The order exists and is unpaid, which is harmless: it is a `pending`
      // Payment row that the result page and the webhook both already know how
      // to resolve. Pressing Renew again makes a second order, not a second
      // charge.
      setError("The payment window has not finished loading. Press Renew again in a moment.");
      setBusy(false);
      return;
    }

    // Back to this page, not the marketing checkout: the student stays in the dashboard.
    const back = `/student/payments/?paid=${encodeURIComponent(result.orderId)}`;
    const checkout = new Razorpay({
      key: result.keyId,
      order_id: result.orderId,
      amount: result.amountMinor,
      currency: result.currency,
      name: "IB Gram",
      description: `${pkg.subject} — ${result.sessions} ${result.sessions === 1 ? "session" : "sessions"}`,
      image: "/images/logo.png",
      prefill: result.prefill,
      handler: () => {
        window.location.href = back;
      },
      modal: { ondismiss: () => setBusy(false) },
    });
    checkout.on("payment.failed", () => {
      window.location.href = back;
    });
    checkout.open();
  }

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" />
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <button type="button" onClick={renew} disabled={busy} {...studentButton(emphasis ? "primary" : "ghost")}>
          {busy ? "Opening…" : "Renew"}
        </button>
        <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {quote.sessions} more {quote.sessions === 1 ? "session" : "sessions"} ·{" "}
          <Money amount={quote.total} currency={quote.currency} className="font-semibold" />
        </p>
      </div>
      {/**
       * Said before the card is entered, not after.
       *
       * A renewal now creates the package as soon as the payment is captured,
       * and books its sessions into the weekly times this student's classes
       * already run in (see fulfilPackage in checkout-loader.ts). What it
       * cannot place is NOT invented — it is arranged with the tutor — and the
       * sentence says so, because a student told "your sessions are booked"
       * who then finds two missing will phone, which is the cost this page
       * exists to remove.
       */}
      <p className="mt-2 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Paying adds these as a new package straight away, booked into the weekly times your classes already run in — any that cannot be placed are arranged with your tutor.
      </p>
      {/* On the thing that failed, and it stays until it is fixed. A payment
          failure is never a toast. */}
      {error && <InlineError className="mt-2.5">{error}</InlineError>}
    </>
  );
}

/* ----------------------------------------------------------------- refund */

/**
 * *Ask for a refund* — the quote, the reason, and the written record.
 *
 * Collapsed by default. A refund control that sits open on every package
 * invites the question on a page a parent opened to check a receipt.
 *
 * ## The zone
 *
 * `refundEligibility` judges the deadline as a CIVIL date, so it needs the
 * zone the student is actually in — never a hardcoded IST, which is wrong by
 * an hour and a half for our Gulf students and can close a window a day
 * early. `viewerTimeZone()` only tells the truth in a browser, so it is read
 * after mount through the `.then()` continuation this repo's lint rule
 * requires. Until it resolves, `zone` is undefined on both the server render
 * and the first client render — identical HTML, so nothing can mismatch on
 * hydration — and it only affects the deadline boundary, which is absent
 * entirely while no refund window is configured.
 *
 * `now` is the page's clock, passed down. Nothing here reads it itself.
 */
function RefundRequest({
  pkg,
  policy,
  configured,
  deskReady,
  now,
  request,
}: {
  pkg: PackageForActions;
  policy: RefundPolicy;
  /** False when nobody has set the terms, which changes the wording, not the sum. */
  configured: boolean;
  /** False when there is nowhere to write the request. Then it is not offered. */
  deskReady: boolean;
  now: number;
  request: OpenRefundRequest | null;
}) {
  const [zone, setZone] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.resolve(viewerTimeZone()).then((value) => {
      if (live) setZone(value);
    });
    return () => {
      live = false;
    };
  }, []);

  const quote = useMemo(() => {
    try {
      return refundEligibility({
        package: { ...pkg, startsAt: new Date(pkg.startsAt) },
        now,
        policy: { ...policy, timeZone: zone },
      });
    } catch {
      // A rate the currency cannot express, which is a data error rather than
      // an ineligible refund. No figure is shown for it; see below.
      return null;
    }
  }, [pkg, policy, zone, now]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get("note") ?? "");
    setBusy(true);
    setError(null);

    const result = await requestPackageRefund({ packageId: pkg.id, timeZone: zone ?? "", note }).catch(
      () => null,
    );
    if (!result) {
      setError("We could not reach our server, so nothing has been sent. Please try again.");
      setBusy(false);
      return;
    }
    if (!result.ok) {
      setError(result.error);
      setBusy(false);
      return;
    }
    setSent(result.alreadyOpen ? "Added to your open refund request." : "Refund request sent.");
    setBusy(false);
  }

  /**
   * The toast is rendered beside EVERY branch below, not inside one.
   *
   * `requestPackageRefund` revalidates this route, so a successful send flips
   * `request` from null to a row and this component switches branch in the
   * same beat. A toast rendered only in the form's branch would unmount
   * before it was read, which is the one failure mode a confirmation must not
   * have.
   */
  const toast = sent ? <Toast message={sent} onDone={() => setSent(null)} /> : null;

  if (request) {
    const tone = request.refundTone ?? (request.closed ? "idle" : request.answered ? "ok" : "warn");
    const word =
      request.refundLabel ??
      (request.closed
        ? "Refund request closed"
        : request.answered
          ? "Refund request answered"
          : "Refund request with the team");
    return (
      <>
        <p className="mt-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--ac-text-sm)]">
          <StatusDot tone={tone} label={word} />
          <span className="min-w-0" style={{ color: "var(--ac-ink-3)" }}>
            {request.requestedLabel ? `asked ${request.requestedLabel}` : "asked"}
            {!request.closed && !request.answered ? " · we reply in writing, here and by email" : ""}
          </span>
        </p>
        {toast}
      </>
    );
  }

  if (!quote) {
    return (
      <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        We cannot quote a refund on this package automatically. Message the team and they will work it out
        with you in writing.
      </p>
    );
  }

  return (
    <>
      <details className="group mt-3 min-w-0">
        <summary
          className="flex min-h-11 cursor-pointer items-center text-[length:var(--ac-text-sm)] font-semibold underline underline-offset-[3px]"
          style={{ color: "var(--ac-navy-500)" }}
        >
          Ask for a refund
        </summary>

        <div className="mt-2 min-w-0 border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
          {/**
           * The figure and the sentence that explains it come from one call,
           * so they cannot disagree. The figure appears only when there IS
           * one: `refundEligibility` returns "0.00" with its refusal, and
           * printing that reads as a broken sum rather than as "nothing is
           * refundable" — which the reason below already says in words.
           */}
          {quote.eligible && (
            <p className="min-w-0">
              <Money amount={quote.amount} currency={quote.currency} className="font-semibold" />
              <span style={{ color: "var(--ac-ink-3)" }}> refundable</span>
            </p>
          )}
          <p className="mt-1.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            {quote.reason}
          </p>
          {quote.deadline && (
            <p className="mt-1.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              Requests accepted until {quote.deadline}.
            </p>
          )}
          {!configured && quote.eligible && (
            <p className="mt-1.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              This is the plain value of your unused sessions. The team confirms the final figure against
              your package terms when they read the request.
            </p>
          )}

          {quote.eligible && !deskReady && (
            <p className="mt-2.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              You can&apos;t send a refund request from this page yet.{" "}
              <Link
                href="/student/messages"
                className="font-semibold underline underline-offset-2"
                style={{ color: "var(--ac-navy-500)" }}
              >
                Message the team
              </Link>{" "}
              with this figure and they will raise it for you, in writing.
            </p>
          )}

          {quote.eligible && deskReady ? (
            <form onSubmit={submit} className="mt-3 min-w-0">
              <label className="block min-w-0">
                <span className="ac-section">Why you are asking (required)</span>
                <textarea
                  name="note"
                  rows={3}
                  required
                  minLength={5}
                  maxLength={1000}
                  className="mt-1.5 block w-full min-w-0 rounded-[var(--ac-radius-sm)] border p-2.5"
                  style={{
                    borderColor: "var(--st-line-input)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                  }}
                  placeholder="Why you are asking, and anything about the sessions so far."
                />
              </label>
              <button type="submit" disabled={busy} {...studentButton("ghost", "mt-2.5")}>
                {busy ? "Sending…" : "Send refund request"}
              </button>
              <p className="mt-2 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                It goes to the team in writing, with the figure above attached, and you can read it in
                Messages. Nobody needs to phone.
              </p>
            </form>
          ) : null}

          {error && <InlineError className="mt-2.5">{error}</InlineError>}
        </div>
      </details>

      {/* The row above has already changed by the time this shows, so a toast
          is the right shape for it — nothing here exists only in the toast. */}
      {toast}
    </>
  );
}

/* ------------------------------------------------------------------ both */

export function PackageActions({
  pkg,
  quote,
  policy,
  configured,
  deskReady,
  now,
  request,
}: {
  pkg: PackageForActions;
  /** Absent when the package's own rate cannot be quoted — then no Renew. */
  quote: RenewalQuote | null;
  policy: RefundPolicy;
  configured: boolean;
  deskReady: boolean;
  now: number;
  request: OpenRefundRequest | null;
}) {
  const left = Math.max(0, pkg.sessionsTotal - pkg.sessionsUsed);

  return (
    <div className="min-w-0">
      {quote && <RenewButton pkg={pkg} quote={quote} emphasis={left <= 2} />}
      <RefundRequest
        pkg={pkg}
        policy={policy}
        configured={configured}
        deskReady={deskReady}
        now={now}
        request={request}
      />
    </div>
  );
}

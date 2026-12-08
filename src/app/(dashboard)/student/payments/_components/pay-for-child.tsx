"use client";

import Script from "next/script";
import { useState } from "react";

import { InlineError, Money, studentButton } from "@/components/student";

import { startPackageRenewal } from "../actions";
import type { RenewalQuote } from "./package-actions";

/**
 * A parent renewing a child's package from the parent's own login (§S5:
 * "parent's card, student's package, one receipt").
 *
 * The same server action as the child's own *Renew*. `startPackageRenewal`
 * re-derives the amount from the package row and asks the family rules whether
 * this viewer may pay for it, so the package id is the whole request — no
 * figure and no child id ever leave this browser.
 *
 * There is no refund control beside it, unlike `PackageActions`. A refund
 * request is a written thread on the account that holds the package, and one
 * raised by a parent needs that thread opened with the parent in it, which
 * does not exist yet. Offering the button would be offering a dead end.
 *
 * ponytail: the gateway glue is `RenewButton`'s, restated because
 * `package-actions.tsx` keeps it private. Export it there and this becomes a
 * wrapper.
 */

type RazorpayCheckout = new (options: {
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
}) => {
  open: () => void;
  on: (event: string, handler: () => void) => void;
};

export function PayForChild({
  packageId,
  subject,
  childName,
  quote,
  emphasis,
}: {
  packageId: string;
  subject: string;
  childName: string;
  quote: RenewalQuote;
  emphasis: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setBusy(true);
    setError(null);

    const result = await startPackageRenewal(packageId).catch(() => null);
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
      setError("The payment window has not finished loading. Press Renew again in a moment.");
      setBusy(false);
      return;
    }

    // Success, failure and dismissal all land on the page that re-reads the
    // real status from Razorpay; the checkout callback is never trusted alone.
    const back = `/student/payments/?paid=${encodeURIComponent(result.orderId)}`;
    const checkout = new Razorpay({
      key: result.keyId,
      order_id: result.orderId,
      amount: result.amountMinor,
      currency: result.currency,
      name: "IB Gram",
      description: `${subject} for ${childName} — ${result.sessions} ${result.sessions === 1 ? "session" : "sessions"}`,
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
        <button type="button" onClick={pay} disabled={busy} {...studentButton(emphasis ? "primary" : "ghost")}>
          {busy ? "Opening…" : "Renew"}
        </button>
        <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {quote.sessions} more {quote.sessions === 1 ? "session" : "sessions"} ·{" "}
          <Money amount={quote.total} currency={quote.currency} className="font-semibold" />
        </p>
      </div>
      <p className="mt-2 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Paid from your card, with the receipt to you. The sessions go on {childName}&apos;s account as soon as the
        payment clears, in the weekly slots their classes already run in — any that cannot be placed there are
        arranged with the tutor.
      </p>
      {/* On the card that failed, and it stays until it is fixed. A payment
          failure is never a toast. */}
      {error && <InlineError className="mt-2.5">{error}</InlineError>}
    </>
  );
}

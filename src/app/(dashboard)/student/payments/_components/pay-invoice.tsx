"use client";

import Script from "next/script";
import { useState } from "react";

import { InlineError, studentButton } from "@/components/student";

import { startInvoicePayment } from "../actions";

/**
 * *Pay now* on an issued invoice. The invoice id is the whole request: the
 * figure comes from the invoice row on the server, and whether this viewer may
 * pay it (theirs, or a child's they hold `money` on) is decided there.
 *
 * ponytail: the Checkout glue is `RenewButton`'s a third time; export one
 * opener from package-actions.tsx if a fourth caller appears.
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
}) => { open: () => void; on: (event: string, handler: () => void) => void };

export function PayInvoiceButton({
  invoiceId,
  child,
  tone = "primary",
}: {
  invoiceId: string;
  child?: string | null;
  /** `go` (orange) only where it is the one time-critical action on the screen. */
  tone?: "go" | "primary";
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setBusy(true);
    setError(null);
    const result = await startInvoicePayment(invoiceId).catch(() => null);
    if (!result || !result.ok) {
      setError(result?.error ?? "We could not reach our server. Nothing has been charged — please try again.");
      setBusy(false);
      return;
    }
    const Razorpay = (window as unknown as { Razorpay?: RazorpayCheckout }).Razorpay;
    if (!Razorpay) {
      setError("The payment window has not finished loading. Press Pay again in a moment.");
      setBusy(false);
      return;
    }
    // Every outcome lands on the page that re-reads the real status, under its
    // own marker: a renewal's `paid=` banner talks about sessions and Renew.
    const back = `/student/payments/?${child ? `child=${encodeURIComponent(child)}&` : ""}invoicePaid=${encodeURIComponent(result.orderId)}`;
    const checkout = new Razorpay({
      key: result.keyId,
      order_id: result.orderId,
      amount: result.amountMinor,
      currency: result.currency,
      name: "IB Gram",
      description: `Invoice ${result.number}`,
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
      <button type="button" onClick={pay} disabled={busy} {...studentButton(tone)}>
        {busy ? "Opening…" : "Pay now"}
      </button>
      {/* Full width, so in a row of buttons it drops under them rather than squeezing beside. */}
      {error && <InlineError className="mt-2.5 w-full">{error}</InlineError>}
    </>
  );
}

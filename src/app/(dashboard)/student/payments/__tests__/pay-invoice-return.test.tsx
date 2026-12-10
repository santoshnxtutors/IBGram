import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where Pay now sends the browser back to, on every outcome Checkout reports.
 *
 * Under its own `invoicePaid=` marker, not a renewal's `paid=`: the Payments
 * page words its banner by the marker, and a renewal's banner talks about
 * sessions added and a Renew button that an invoice does not have.
 */
const h = vi.hoisted(() => ({ start: vi.fn() }));

vi.mock("../actions", () => ({ startInvoicePayment: h.start }));
vi.mock("next/script", () => ({ default: () => null }));

const { PayInvoiceButton } = await import("../_components/pay-invoice");

type Options = { handler: () => void };

/** What the button handed Checkout, and the failure hook it registered. */
let opened: Options | null;
let onFailed: (() => void) | null;
/** Where the page thinks it is, so the navigation is visible. */
let here: { href: string };

beforeEach(() => {
  opened = null;
  onFailed = null;
  here = { href: "http://localhost/student/payments/" };
  Object.defineProperty(window, "location", { configurable: true, value: here });
  (window as unknown as { Razorpay: unknown }).Razorpay = class {
    constructor(options: Options) {
      opened = options;
    }
    on(event: string, handler: () => void) {
      if (event === "payment.failed") onFailed = handler;
    }
    open() {}
  };
  h.start.mockResolvedValue({
    ok: true,
    keyId: "rzp_test_key",
    orderId: "order_INV41",
    amountMinor: 120_000,
    currency: "INR",
    total: "1200.00",
    number: "INV-2026-000041",
    prefill: {},
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
});

async function press(child: string | null) {
  render(<PayInvoiceButton invoiceId="inv_1" child={child} />);
  fireEvent.click(screen.getByRole("button", { name: "Pay now" }));
  await waitFor(() => expect(opened).not.toBeNull());
}

describe("Pay now's way back", () => {
  it("brings a paid invoice back under its own marker, not a renewal's", async () => {
    await press(null);
    opened!.handler();

    expect(here.href).toBe("/student/payments/?invoicePaid=order_INV41");
  });

  it("brings a failed one back the same way, keeping a parent's child in view", async () => {
    await press("stu_1");
    onFailed!();

    expect(here.href).toBe("/student/payments/?child=stu_1&invoicePaid=order_INV41");
  });
});

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * /payment says what the card is charged.
 *
 *   - With ?cur=USD the page printed "You will be charged USD …" and put the
 *     converted figure on the Pay button, while the order is created in the
 *     tutor's currency. The charge stays in the tutor's currency; USD is "≈".
 *   - A payment that bought no plan was told "the lessons are added …".
 *
 * Server components, walked as element trees: the async parts are called with
 * their props, nothing is rendered to HTML.
 */

const h = vi.hoisted(() => ({ fulfilment: null as unknown }));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/booking/checkout-loader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/checkout-loader")>()),
  loadCheckoutTutor: async () => ({
    id: "t-1",
    slug: "priya",
    displayName: "Priya Menon",
    hourlyRate: "2500.00",
    currency: "INR",
    city: null,
    subjects: [],
  }),
  fulfilPackage: async () => h.fulfilment,
}));
vi.mock("@/lib/razorpay", () => ({
  ORDER_ID_RE: /^order_[A-Za-z0-9]+$/,
  lastFailureReason: async () => null,
  syncPayment: async () => ({ status: "paid", orderId: "order_abc", customerName: "Asha", tutorName: "Priya Menon" }),
}));
vi.mock("@/lib/booking/currency-rates", () => ({
  ratedCurrencies: async () => ["INR", "USD"],
  convertPrice: async ({ to }: { to: string }) => ({
    amount: "120.00",
    currency: to,
    rateText: "1 USD = 83.00 INR",
    asOf: new Date("2026-11-30T00:00:00.000Z"),
    approximate: false,
  }),
}));
vi.mock("../PaymentForm", () => ({ PaymentForm: function PaymentForm() { return null; } }));
vi.mock("../CurrencyChooser", () => ({ CurrencyChooser: () => null }));
vi.mock("../FreeAmountForm", () => ({ FreeAmountForm: () => null }));
vi.mock("@/components/payment/Invoice", () => ({ Invoice: () => null }));
vi.mock("@/components/payment/InvoiceDownloadButton", () => ({ InvoiceDownloadButton: () => null }));

const { default: PaymentPage } = await import("../page");
const { formatExact } = await import("@/lib/booking/checkout-loader");
const { planById, quotePlan } = await import("@/lib/booking/plans");

/** The page, with each async component's own output put in place of it. */
async function tree(params: Record<string, string>): Promise<ReactNode> {
  const expand = async (node: ReactNode): Promise<ReactNode> => {
    if (Array.isArray(node)) return Promise.all(node.map(expand));
    if (!isValidElement(node)) return node;
    const element = node as ReactElement<{ children?: ReactNode }>;
    if (typeof element.type === "function" && element.type.constructor.name === "AsyncFunction") {
      return expand(await (element.type as (props: unknown) => Promise<ReactNode>)(element.props));
    }
    return { ...element, props: { ...element.props, children: await expand(element.props.children) } } as ReactElement;
  };
  return expand(await PaymentPage({ searchParams: Promise.resolve(params) }));
}

function find(node: ReactNode, match: (element: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, match);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  return match(element) ? element : find(element.props.children as ReactNode, match);
}

function text(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (!isValidElement(node)) return "";
  return text((node as ReactElement<{ children?: ReactNode }>).props.children);
}

describe("/payment checkout with ?cur=", () => {
  it("puts the tutor's-currency total on the Pay button, and the USD figure only as an approximation", async () => {
    const page = await tree({ tutor: "priya", plan: "standard", cur: "USD" });
    const { quote: sum } = quotePlan(
      { hourlyRate: "2500.00", currency: "INR" },
      planById("standard")!,
      new Date(),
    );

    const form = find(page, (element) => (element.type as { name?: string }).name === "PaymentForm");
    expect(form?.props.amountLabel).toBe(formatExact(sum.total, sum.currency));
    expect(text(page)).not.toContain("You will be charged");
    expect(text(page)).toContain("≈ USD");
  });
});

describe("/payment result", () => {
  it("promises no lessons for a payment that bought no plan", async () => {
    h.fulfilment = { state: "none", reason: "this payment did not buy a plan", planless: true };

    const page = await tree({ order_id: "order_abc" });

    expect(text(page)).toContain("Your payment is recorded.");
    expect(text(page)).not.toContain("lessons are added");
  });
});

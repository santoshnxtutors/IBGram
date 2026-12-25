import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PriceView } from "@/lib/resources/money";
import type { CatalogueItem } from "@/lib/resources/types";

/**
 * The dollar price beside a local one (owner, 25 Dec 2026): the buy box says
 * "International price US$119 · same price worldwide" under the charged
 * amount; option rows and cards say "₹12,000 · US$119". In dollars, nothing
 * extra.
 */

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("@/lib/resources/checkout-actions", () => ({
  offerAction: vi.fn(async () => null),
  quoteAction: vi.fn(async () => null),
  startCheckoutAction: vi.fn(),
  confirmPaymentAction: vi.fn(),
  licenseQuoteAction: vi.fn(async () => null),
}));

const { BuyCard, UsdLine } = await import("../BuyCard");
const { PriceTag } = await import("../Catalogue");
const { Choices, mypYearRows } = await import("../Choices");

const inr = (amount: number, usd: number, was?: [number, number]): PriceView => ({
  currency: "INR",
  amount,
  minor: amount * 100,
  label: `₹${amount.toLocaleString("en-IN")}`,
  converted: true,
  rateText: "1 USD = 92.5000 INR",
  usd,
  ...(was && { was: { amount: was[0], label: `₹${was[0].toLocaleString("en-IN")}`, usd: was[1] }, note: "Launch price until 31 Jan 2027" }),
});
const usd = (amount: number, was?: number): PriceView => ({
  currency: "USD",
  amount,
  minor: amount * 100,
  label: `$${amount}`,
  converted: false,
  rateText: null,
  usd: amount,
  ...(was && { was: { amount: was, label: `$${was}`, usd: was }, note: "Launch price until 31 Jan 2027" }),
});

const pick = (code: string) => window.localStorage.setItem("ibg_cur2", code);
const options = [
  { value: "USD", label: "USD · US dollar", pinned: true },
  { value: "INR", label: "INR · Indian rupee", pinned: true },
];

beforeEach(() => window.localStorage.clear());

describe("UsdLine", () => {
  it("names the launch dollars, the full dollars struck through, under a local price", () => {
    const { container } = render(<UsdLine price={inr(12000, 119, [13000, 139])} />);
    expect(container.textContent).toBe("International price US$139 US$119 · same price worldwide");
    expect(container.querySelector("s")?.textContent).toBe("US$139");
  });

  it("an upgrade: the dollars left to pay, nothing struck", () => {
    const { container } = render(<UsdLine price={inr(3700, 40)} />);
    expect(container.textContent).toBe("International price US$40 · same price worldwide");
  });

  it("struck={false} leaves the full price out", () => {
    const { container } = render(<UsdLine price={inr(12000, 119, [13000, 139])} struck={false} />);
    expect(container.querySelector("s")).toBeNull();
    expect(container.textContent).toBe("International price US$119 · same price worldwide");
  });

  it("is nothing in dollars, or without a dollar figure", () => {
    expect(render(<UsdLine price={usd(119, 139)} />).container.innerHTML).toBe("");
    expect(render(<UsdLine price={{ ...inr(12000, 119), usd: undefined }} />).container.innerHTML).toBe("");
  });
});

describe("BuyCard", () => {
  const prices = { USD: usd(119, 139), INR: inr(12000, 119, [13000, 139]) };

  it("keeps the charged rupee figure big, the dollar line under it, and the conversion sentence", async () => {
    pick("INR");
    render(<BuyCard slug="myp-extended-maths-4-5" access="2 years access" prices={prices} options={options} />);
    await waitFor(() => expect(screen.getByText("₹12,000")).toBeTruthy());
    expect(screen.getByText(/International price/).textContent).toBe("International price US$139 US$119 · same price worldwide");
    expect(screen.getByText(/Converted from the US dollar price/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Buy for ₹12,000/ })).toBeTruthy();
  });

  it("in dollars shows nothing extra", async () => {
    pick("USD");
    render(<BuyCard slug="myp-extended-maths-4-5" access="2 years access" prices={prices} options={options} />);
    await waitFor(() => expect(screen.getByText("$119")).toBeTruthy());
    expect(screen.queryByText(/International price/)).toBeNull();
    expect(document.body.textContent).not.toContain("US$");
  });
});

describe("PriceTag", () => {
  it("local first, the dollars small after a middle dot", async () => {
    pick("INR");
    const { container } = render(<PriceTag prices={{ USD: usd(119, 139), INR: inr(12000, 119, [13000, 139]) }} />);
    await waitFor(() => expect(container.textContent).toBe("₹13,000₹12,000· US$119"));
  });

  it("below: the dollars on their own line", async () => {
    pick("INR");
    const { container } = render(<PriceTag usd="below" prices={{ USD: usd(219), INR: inr(21000, 219) }} />);
    await waitFor(() => expect(container.textContent).toBe("₹21,000US$219"));
  });

  it("in dollars, just the dollar price", async () => {
    pick("USD");
    const { container } = render(<PriceTag prices={{ USD: usd(119, 139), INR: inr(12000, 119, [13000, 139]) }} />);
    await waitFor(() => expect(container.textContent).toBe("$139$119"));
  });
});

describe("Choose your years", () => {
  const item = (slug: string, years: number[]): CatalogueItem =>
    ({ slug, title: slug, kind: "suite", programme: "IB MYP", accessDays: 730, details: { years } }) as unknown as CatalogueItem;

  it("each year option carries its dollar price after the local one", async () => {
    pick("INR");
    const both = item("myp-extended-maths-4-5", [4, 5]);
    const rows = mypYearRows(both, [item("myp-extended-maths-4", [4])]);
    render(
      <Choices
        title="Choose your years"
        rows={[rows.lead!]}
        more={rows.rest}
        current={both.slug}
        prices={{ "myp-extended-maths-4-5": { USD: usd(219), INR: inr(21000, 219) }, "myp-extended-maths-4": { USD: usd(129), INR: inr(12000, 129) } }}
      />,
    );
    await waitFor(() => expect(screen.getByText("US$219")).toBeTruthy());
    expect(screen.getAllByText("US$129")).toHaveLength(1);
  });
});

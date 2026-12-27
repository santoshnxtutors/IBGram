import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PriceView } from "@/lib/resources/money";
import type { MypOffer } from "@/lib/resources/storefront";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("@/lib/resources/checkout-actions", () => ({
  offerAction: vi.fn(),
  quoteAction: vi.fn(),
  startCheckoutAction: vi.fn(),
  confirmPaymentAction: vi.fn(),
  licenseQuoteAction: vi.fn(),
}));

const { Storefront } = await import("../Storefront");

const ext = { slug: "ext", name: "Extended Maths", subject: "Mathematics", questions: 35 };
const std = { slug: "std", name: "Standard Maths", subject: "Mathematics", questions: 30 };
const bio = { slug: "bio", name: "Biology", subject: "Biology", questions: 7 };
const offer = (slug: string, over: Partial<MypOffer>): MypOffer => ({
  slug,
  title: slug,
  access: "2 years",
  questions: 1,
  span: "both",
  level: null,
  subjects: [bio],
  bundle: false,
  ...over,
});
const myp = [
  offer("all-ext", { level: "extended", subjects: [ext, bio], bundle: true }),
  offer("all-std", { level: "standard", subjects: [std, bio], bundle: true }),
  offer("ext", { level: "extended", subjects: [ext] }),
  offer("std", { level: "standard", subjects: [std] }),
  offer("bio", {}),
  offer("bio-4", { span: "4" }),
];
const usd = (amount: number): Record<string, PriceView> => ({
  USD: { currency: "USD", amount, minor: amount * 100, label: `$${amount}`, converted: false, rateText: null, usd: amount },
});
const prices = { "all-ext": usd(200), "all-std": usd(180), ext: usd(139), std: usd(109), bio: usd(139), "bio-4": usd(79) };

const show = () => render(<Storefront dp={[]} myp={myp} family={{ slug: "family", summary: "Both children." }} prices={prices} />);
const every = () => [...document.querySelectorAll("#myp a")];
const href = (a: Element) => a.getAttribute("href");
const shown = () => every().filter((a) => !a.closest("[hidden]")).map(href);

beforeEach(() => window.localStorage.clear());

describe("Storefront", () => {
  it("keeps a link to every product in the page, and shows only what the two answers lead to", () => {
    show();
    expect(new Set(every().map(href))).toEqual(new Set(myp.map((o) => `/resources/${o.slug}/`)));
    expect(shown()).toEqual(["/resources/all-ext/", "/resources/ext/", "/resources/bio/"]);
    fireEvent.click(screen.getByRole("radio", { name: /^Standard/ }));
    expect(shown()).toEqual(["/resources/all-std/", "/resources/std/", "/resources/bio/"]);
    fireEvent.click(screen.getByRole("radio", { name: /^MYP 4 only/ }));
    expect(shown()).toEqual(["/resources/bio-4/"]);
    expect(screen.queryByRole("radio", { name: /^MYP 5 only/ })).toBeNull();
  });

  it("states the saving against the same courses one by one, at the prices shown", () => {
    show();
    expect(screen.getByText("$78 less than the two courses one by one ($278)")).toBeTruthy();
    expect(document.querySelector('a[href="/resources/family/"]')?.textContent).toContain("Both children.");
  });
});

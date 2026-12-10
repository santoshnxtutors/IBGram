import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const { builtInTemplate } = await import("../templates");

/**
 * The invoice email goes out for every invoice staff issue, and most of them
 * cannot be paid online: a package, a taxed or a zero invoice has no Pay now
 * on the page this email links to. So the email must not promise one.
 */
describe("the invoice.issued email", () => {
  it("sends the family to the invoice to see how to pay it, never promising an online payment", () => {
    const body = builtInTemplate("invoice.issued")!.render({
      name: "Priya Mehta",
      number: "IBG-2026-0042",
      amount: "₹1,180.00",
      dueOn: "15 December 2026",
      ctaHref: "https://www.ibgram.com/student/payments/invoices/inv_123/",
    });

    expect(body.text).toContain("Open it to see how to pay it, or use Save as PDF to keep a copy.");
    expect(body.text).not.toMatch(/pay online/i);
    expect(body.html).not.toMatch(/pay online/i);
  });
});

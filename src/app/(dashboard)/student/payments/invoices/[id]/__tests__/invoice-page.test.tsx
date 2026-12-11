import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { Prisma } from "@prisma/client";

/**
 * The invoice document, RENDERED.
 *
 * This route IS the "downloadable invoice" studentplan.md §S5 asks for:
 * `Invoice.pdfUrl` was read by the payments list and written by nothing, so
 * the Download link appeared for no student ever. The replacement is a page
 * the browser prints, which means the thing worth testing is not a column but
 * whether the sheet and its print rules actually reach the HTML — a gate on
 * the loader proves nothing about that.
 *
 * Prisma and the session are mocked; `loadStudentInvoice` runs for real, so
 * these cover the wiring rather than restating it.
 */
const db = vi.hoisted(() => ({ user: vi.fn(), invoiceFindFirst: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** `renderToStaticMarkup` mounts no app router, and the shell's islands want one. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/student/payments",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: db.user }));
// The Checkout island is its own file with its own server action; here only its presence matters.
vi.mock("../../../_components/pay-invoice", () => ({ PayInvoiceButton: () => <button type="button">Pay now</button> }));
vi.mock("@/lib/db", () => {
  const prisma = { invoice: { findFirst: db.invoiceFindFirst } };
  return { prisma, default: prisma };
});

const Page = (await import("../page")).default;

const D = (value: string) => new Prisma.Decimal(value);

function invoiceRow(over: Record<string, unknown> = {}) {
  return {
    id: "inv_1",
    number: "INV-2026-0041",
    kind: "package",
    packageId: "pkg_1",
    status: "issued",
    amount: D("1200.00"),
    tax: D("216.00"),
    currency: "INR",
    issuedAt: new Date("2026-03-01T06:00:00.000Z"),
    dueAt: new Date("2026-03-15T06:00:00.000Z"),
    paidAt: null,
    notes: null,
    package: { subject: "Mathematics AA HL", sessionsTotal: 8 },
    tutor: { displayName: "Priya R" },
    payment: { orderId: "order_Nq3k9" },
    ...over,
  };
}

/** React writes `<!-- -->` between adjacent text children. */
async function markup(): Promise<string> {
  const element = await Page({ params: Promise.resolve({ id: "inv_1" }) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  db.user.mockResolvedValue({
    id: "stu_1",
    email: "parent@example.com",
    username: "aarav",
    firstName: "Aarav",
    lastName: "Mehta",
    avatarUrl: null,
    accountType: "student",
    roles: [],
    permissions: [],
  });
  db.invoiceFindFirst.mockResolvedValue(invoiceRow());
});

describe("the student invoice document", () => {
  it("prints the number, the line it was for, and the total", async () => {
    const html = await markup();

    expect(html).toContain("INV-2026-0041");
    expect(html).toContain("8 sessions · Mathematics AA HL");
    // ₹1,200.00 + ₹216.00. The total is the figure a parent claims back, so it
    // is asserted as the page writes it rather than as a number.
    expect(html).toContain("1,416.00");
  });

  it("dates the document in IST, whatever zone rendered it", async () => {
    // 1 March 06:00 UTC is 11:30 on the 2nd nowhere and the 1st in India. A
    // server in another zone must not shift an issue date on a filed document.
    const html = await markup();

    expect(html).toContain("1 Mar 2026");
    expect(html).toContain("15 Mar 2026");
  });

  it("names the tutor and the gateway reference when the row has them", async () => {
    db.invoiceFindFirst.mockResolvedValue(invoiceRow({ status: "paid", paidAt: new Date("2026-03-02T06:00:00.000Z") }));
    const html = await markup();

    expect(html).toContain("Priya R");
    expect(html).toContain("order_Nq3k9");
  });

  it("offers Pay now on a Due invoice that can be paid online, and keeps an unpaid order's id off the document", async () => {
    // A block of classes billed tax-free, with no package: what the card path takes.
    db.invoiceFindFirst.mockResolvedValue(invoiceRow({ kind: "tuition", packageId: null, package: null, tax: D("0.00") }));
    const html = await markup();

    expect(html).toContain("Pay now");
    expect(html).not.toContain("cannot be paid online");
    expect(html).not.toContain("order_Nq3k9");
  });

  it("says how to pay a Due invoice that cannot be paid online, instead of a Pay now that would refuse", async () => {
    // The default row: a package, with tax. startInvoicePayment refuses both.
    const html = await markup();

    expect(html).not.toContain("Pay now");
    // No page holds IBGram's bank details, so the sentence sends the family to
    // the team for them, rather than to a transfer with nowhere to send it.
    expect(html.replace(/<[^>]+>/g, "")).toContain(
      "This invoice cannot be paid online. Message the IBGram team for the bank account details, and quote INV-2026-0041 on the transfer.",
    );
    expect(html).toContain('href="/student/messages"');
    expect(html).not.toContain("pay by bank transfer quoting");
  });

  it("omits those lines entirely rather than printing a dash for them", async () => {
    // An office adjustment has no tutor and no gateway order. "Tutor: —" on a
    // document reads as missing information rather than as not applicable.
    db.invoiceFindFirst.mockResolvedValue(invoiceRow({ tutor: null, payment: null }));

    const html = await markup();

    expect(html).not.toContain("Tutor:");
    expect(html).not.toContain("Gateway reference:");
  });

  it("carries the print rules, guarded so a later print is not blank", async () => {
    const html = await markup();

    // The sheet is what the rules make visible, and the `:has` guard is what
    // keeps a hoisted style element from hiding every element on some OTHER
    // student page printed after a client navigation away from here.
    expect(html).toContain("s5-invoice-sheet");
    expect(html).toContain("body:has(.s5-invoice-sheet) *");
    // `visibility`, not `display`: the sheet is nested inside the student
    // shell, so hiding an ancestor by display would take the sheet with it.
    expect(html).toContain("visibility: hidden");
  });

  it("offers a way to save it, and a way back", async () => {
    const html = await markup();

    expect(html).toContain("Save as PDF");
    expect(html).toContain('href="/student/payments/"');
  });
});

describe("when the document cannot be shown", () => {
  it("says the section is not switched on rather than printing a zero total", async () => {
    db.invoiceFindFirst.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `Invoice` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );

    const html = await markup();

    // The kit's NotMigrated wording ("… aren’t available yet"), not a fixed sentence of this page's.
    expect(html).toContain("Invoices aren’t available yet");
    // A zero IS a figure. An invoice sheet totalling ₹0.00 because a migration
    // is behind is worse than no sheet.
    expect(html).not.toContain("s5-invoice-sheet");
    expect(html).not.toContain("0.00");
  });

  it("404s for an invoice that is not this student's", async () => {
    // The loader scopes on `studentId`, so Prisma answers null for "not yours"
    // and "no such row" alike — and the page must not distinguish them either.
    db.invoiceFindFirst.mockResolvedValue(null);

    await expect(markup()).rejects.toThrow("notFound");
  });
});

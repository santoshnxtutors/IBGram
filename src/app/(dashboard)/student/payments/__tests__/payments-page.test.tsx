import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Payments page, RENDERED, in the two postures it now has: the student's
 * own, and a linked parent's view of a child through `?child=`.
 *
 * The rules themselves are tested where they live (`childScopes`,
 * `childView`, the renewal action), and `childView` runs for real here — only
 * the reads are replaced. What only a render can prove is the wiring that
 * would leak if it were wrong: that an id the family rules did not list gets
 * the refusal and no data read at all, that a listed child's money is read
 * under the CHILD's id and not the parent's, that a parent is offered the pay
 * control and not the refund form that writes to a thread only the child is
 * in — and that each package now says which tutor it is with.
 */

const h = vi.hoisted(() => ({
  user: vi.fn(),
  loadChildren: vi.fn(),
  loadStudentMoney: vi.fn(),
  loadStudentPackageTerms: vi.fn(),
  syncPayment: vi.fn(),
  fulfilPackage: vi.fn(),
}));

vi.mock("@/lib/razorpay", () => ({ ORDER_ID_RE: /^[\w-]{3,45}$/, syncPayment: h.syncPayment }));
vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: h.fulfilPackage }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/student/payments",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.user }));
// The real module, so the page asks the real `childView`; only its reads are
// replaced, and Prisma with them.
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("@/lib/student/payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/student/payments")>()),
  loadChildren: h.loadChildren,
  loadStudentMoney: h.loadStudentMoney,
  loadStudentPackageTerms: h.loadStudentPackageTerms,
}));
// The server actions are references in a real build; here they must not drag
// Prisma and the gateway into a render test.
vi.mock("../actions", () => ({ startPackageRenewal: vi.fn(), requestPackageRefund: vi.fn(), startInvoicePayment: vi.fn() }));
vi.mock("@/lib/student/invoice-payment", () => ({ settleInvoicePayment: vi.fn(async () => "none") }));

const Page = (await import("../page")).default;

const NOW = Date.UTC(2026, 2, 15, 9, 30);

const MONEY = {
  migrated: true,
  packages: [
    {
      id: "pkg_1",
      subject: "IB HL Maths",
      tutorName: "Priya R",
      tutorSlug: "priya-r",
      sessionsTotal: 10,
      sessionsUsed: 8,
      ratePerSession: "2000.00",
      currency: "INR",
      status: "active",
      expiresAt: null,
    },
  ],
  invoices: [
    {
      id: "inv_1",
      number: "INV-2026-000041",
      kind: "tuition",
      packageId: null,
      amount: "1200.00",
      tax: "0.00",
      total: "1200.00",
      currency: "INR",
      status: "issued",
      issuedAt: new Date("2026-03-01T06:00:00Z"),
      dueAt: new Date("2026-03-20T06:00:00Z"),
      paidAt: null,
      tutorName: "Priya R",
    },
  ],
  payments: [],
  sessionsLeft: 2,
  outstanding: 1,
};

const TERMS = {
  migrated: true,
  packages: [
    {
      id: "pkg_1",
      subject: "IB HL Maths",
      tutorId: "tut_1",
      tutorName: "Priya R",
      sessionsTotal: 10,
      sessionsUsed: 8,
      ratePerSession: "2000.00",
      currency: "INR",
      status: "active",
      startsAt: new Date("2026-02-15T06:00:00Z"),
      paymentId: null,
    },
  ],
  requests: [],
  refundDeskReady: true,
  now: NOW,
};

/** Every scope a linked parent always holds — what `childScopes` grants today. */
const AARAV = {
  studentId: "stu_1",
  name: "Aarav Mehta",
  email: "aarav@example.com",
  allowed: ["classes", "attendance", "money"],
};

/** React writes `<!-- -->` between adjacent text children. */
async function markup(child?: string): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(child ? { child } : {}) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, "");
}

/** The words a reader sees, with the tags (a link inside a sentence) taken out. */
const words = (html: string) => html.replace(/<[^>]+>/g, "");

/** The page on the way back from Checkout, for an order Razorpay now reports as `status`. */
async function back(status: string, params: Record<string, string>): Promise<string> {
  h.syncPayment.mockResolvedValue({ status, studentId: "stu_1", payerUserId: "par_1" });
  h.fulfilPackage.mockResolvedValue({ state: "none", reason: "test" });
  return words(renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) })));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue({ id: "par_1", email: "priya.parent@example.com", firstName: "Priya", lastName: "Mehta" });
  h.loadChildren.mockResolvedValue([AARAV]);
  h.loadStudentMoney.mockResolvedValue(MONEY);
  h.loadStudentPackageTerms.mockResolvedValue(TERMS);
});

describe("a parent's view of a child", () => {
  it("refuses an id the family rules did not list, and reads nothing about it", async () => {
    const html = await markup("stu_somebody_else");

    expect(html).toContain("That is not one of your children");
    // Not a name, not a figure — and not even a query under that id.
    expect(h.loadStudentMoney).not.toHaveBeenCalled();
    expect(h.loadStudentPackageTerms).not.toHaveBeenCalled();
    expect(html).not.toContain("INV-2026-000041");
  });

  it("reads a listed child's money under the child's id, never the parent's", async () => {
    const html = await markup("stu_1");

    expect(h.loadStudentMoney).toHaveBeenCalledWith("stu_1");
    expect(h.loadStudentPackageTerms).toHaveBeenCalledWith("stu_1");
    expect(html).toContain("Viewing as parent of");
    expect(html).toContain("Aarav Mehta");
  });

  it("offers the parent Renew on their own card, and not the child's refund form", async () => {
    const html = await markup("stu_1");

    expect(html).toContain("Paid from your card");
    expect(html).toContain(">Renew<");
    // The refund form writes into a thread only the child is in, so on a
    // parent's screen it could only ever fail.
    expect(html).not.toContain("Ask for a refund");
  });

  it("does not link an invoice document the parent's login cannot open", async () => {
    // The document route is scoped to the account the invoice is addressed
    // to. A link a parent presses and gets a 404 from is worse than none.
    expect(await markup("stu_1")).not.toContain("/student/payments/invoices/inv_1/");
  });

  it("refuses a listed child whose grant lacks money, rather than showing an empty page", async () => {
    // An empty Payments page reads as "nothing was ever paid". A grant that
    // does not include money has to read as a refusal, and read nothing.
    h.loadChildren.mockResolvedValue([{ ...AARAV, allowed: ["classes", "attendance"] }]);

    const html = await markup("stu_1");

    expect(html).toContain("That is not one of your children");
    expect(h.loadStudentMoney).not.toHaveBeenCalled();
  });

  it("tells a parent back from paying the child's invoice what an invoice payment did", async () => {
    // Pay now in a child's view returns with `child=` kept, and the parent as the payer.
    const html = await back("paid", { child: "stu_1", invoicePaid: "order_ABC123" });

    expect(html).toContain("The receipt is in the payment history below.");
    expect(html).not.toContain("Your sessions are added");
  });

  it("links across to the same child's classes, keeping them in view", async () => {
    // The rail does not carry `?child=`, so without this a parent who wants
    // the timetable next lands on their own.
    expect(await markup("stu_1")).toContain('href="/student/schedule?child=stu_1"');
  });
});

describe("the student's own view", () => {
  beforeEach(() => {
    h.user.mockResolvedValue({ id: "stu_1", email: "aarav@example.com", firstName: "Aarav", lastName: "Mehta" });
    h.loadChildren.mockResolvedValue([]);
  });

  it("settles the student's own order on return from checkout and says so", async () => {
    h.syncPayment.mockResolvedValue({ status: "paid", studentId: "stu_1", payerUserId: "stu_1" });
    h.fulfilPackage.mockResolvedValue({ state: "none", reason: "test" });
    const element = await Page({ searchParams: Promise.resolve({ paid: "order_ABC123" }) });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Payment received");
    expect(h.fulfilPackage).toHaveBeenCalledWith("order_ABC123");
  });

  it("says nothing about somebody else's order id in the URL", async () => {
    h.syncPayment.mockResolvedValue({ status: "paid", studentId: "stu_other", payerUserId: "par_other" });
    const element = await Page({ searchParams: Promise.resolve({ paid: "order_ABC123" }) });
    const html = renderToStaticMarkup(element);
    expect(html).not.toContain("Payment received");
    expect(h.fulfilPackage).not.toHaveBeenCalled();
  });

  it("says which tutor each package is with, and links to their page", async () => {
    const html = await markup();

    expect(html).toContain("With ");
    expect(html).toContain('href="/tutor-profile/priya-r/"');
    expect(html).toContain("Priya R");
  });

  it("keeps the refund form and the invoice document for the account they belong to", async () => {
    const html = await markup();

    expect(html).toContain("Ask for a refund");
    expect(html).toContain('href="/student/payments/invoices/inv_1/"');
    expect(html).not.toContain("Viewing as parent of");
  });

  it("no longer sends anyone to type an amount into a checkout that has no amount box", async () => {
    // `/payment/` sells plans at a fixed price. The old section told a
    // student to forward it "with the amount", which nobody could enter.
    const html = await markup();

    expect(html).not.toContain('href="/payment/"');
    expect(html).not.toContain("Email to enter at the checkout");
    expect(html).toContain("Quote the invoice number so it is matched to your account");
  });

  it("offers Pay now only on an invoice that can be paid online, and says how to pay the others", async () => {
    // The second is a package charge, which startInvoicePayment refuses.
    h.loadStudentMoney.mockResolvedValue({
      ...MONEY,
      invoices: [
        MONEY.invoices[0],
        { ...MONEY.invoices[0], id: "inv_2", number: "INV-2026-000042", kind: "package", packageId: "pkg_1" },
      ],
      outstanding: 2,
    });

    const html = await markup();

    expect(html.split(">Pay now<").length - 1).toBe(1);
    // No page holds IBGram's bank details, so the team is who gives them.
    expect(words(html)).toContain(
      "Cannot be paid online. Message the IBGram team for the bank account details, and quote INV-2026-000042 on the transfer.",
    );
    expect(html).toContain('href="/student/messages"');
    expect(words(html)).not.toContain("quote INV-2026-000041");
    expect(html).not.toContain("pay by bank transfer quoting");
    // The section below no longer promises a Pay now button on every invoice,
    // and says where the account details come from.
    expect(html).not.toContain("Pay each one by card");
    expect(words(html)).toContain("Paying by bank transfer? Ask the team for the account details first.");
  });

  it("tells a renewal's return what it did, word for word as before", async () => {
    expect(await back("paid", { paid: "order_ABC123" })).toContain(
      "Payment received — thank youYour sessions are added below and the invoice is in your history.",
    );
    expect(await back("pending", { paid: "order_ABC123" })).toContain(
      "Your bank has not confirmed it yet. Refresh in a minute; nothing is charged twice.",
    );
    expect(await back("failed", { paid: "order_ABC123" })).toContain("Nothing was charged. Press Renew to try again.");
  });

  it("tells an invoice's return what it did: no sessions added, and Pay now, not Renew, to try again", async () => {
    // An invoice payment adds no sessions, and an invoice has no Renew button.
    const paid = await back("paid", { invoicePaid: "order_ABC123" });
    expect(paid).toContain("Payment received — thank youThe receipt is in the payment history below.");
    expect(paid).not.toContain("Your sessions are added");
    expect(h.fulfilPackage).toHaveBeenCalledWith("order_ABC123");

    const pending = await back("pending", { invoicePaid: "order_ABC123" });
    expect(pending).toContain("Payment is being confirmed");
    expect(pending).toContain("Refresh in a minute, before trying to pay again.");

    const failed = await back("failed", { invoicePaid: "order_ABC123" });
    expect(failed).toContain("The payment did not go through");
    expect(failed).toContain("Nothing was charged. Press Pay now on the invoice to try again.");
    expect(failed).not.toContain("Renew to try again");
  });

  it("shows each invoice at its total with tax, in the list and in the bank-transfer list", async () => {
    h.loadStudentMoney.mockResolvedValue({
      ...MONEY,
      invoices: [{ ...MONEY.invoices[0], amount: "1000.00", tax: "180.00", total: "1180.00" }],
    });

    const html = await markup();

    expect(html.split("₹1,180.00").length - 1).toBe(2);
    expect(html).not.toContain("₹1,000.00");
  });

  it("calls a voided invoice Cancelled, not Refunded: nothing was paid back", async () => {
    h.loadStudentMoney.mockResolvedValue({ ...MONEY, invoices: [{ ...MONEY.invoices[0], status: "void" }], outstanding: 0 });

    const html = await markup();

    expect(html).toContain("Cancelled");
    expect(html).not.toContain("Refunded");
  });

  it("treats ?child= naming the viewer themself as their own page, not a refusal", async () => {
    const html = await markup("stu_1");

    expect(html).not.toContain("That is not one of your children");
    expect(h.loadStudentMoney).toHaveBeenCalledWith("stu_1");
  });
});

describe("a parent's own page", () => {
  it("offers each child the family rules let them pay for", async () => {
    h.loadStudentMoney.mockResolvedValue({ ...MONEY, packages: [], invoices: [] });
    h.loadStudentPackageTerms.mockResolvedValue({ ...TERMS, packages: [] });

    const html = await markup();

    expect(html).toContain('href="/student/payments?child=stu_1"');
    expect(h.loadStudentMoney).toHaveBeenCalledWith("par_1");
  });

  it("lists what they paid for a child, and says whose lessons it bought", async () => {
    // The renewal is the child's package on the parent's card. Before the
    // payer half of the read, this page told the parent "Nothing has been
    // charged to this account" about money that had left it.
    h.loadStudentMoney.mockResolvedValue({
      ...MONEY,
      packages: [],
      invoices: [],
      payments: [
        {
          id: "pay_1",
          orderId: "order_Rn42",
          amount: "20000.00",
          currency: "INR",
          status: "paid",
          method: "upi",
          note: null,
          tutorName: "Priya R",
          paidAt: new Date("2026-03-10T06:00:00Z"),
          createdAt: new Date("2026-03-10T06:00:00Z"),
          paidFor: "Aarav Mehta",
        },
      ],
    });
    h.loadStudentPackageTerms.mockResolvedValue({ ...TERMS, packages: [] });

    const html = await markup();

    expect(html).toContain("order_Rn42");
    expect(html).toContain("For Aarav Mehta");
    expect(html).not.toContain("Nothing has been charged to this account");
  });
});

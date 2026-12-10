import { Prisma } from "@prisma/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Finance insights, RENDERED.
 *
 * `insights.test.ts` proves the arithmetic. This proves the page draws it, and
 * draws it honestly — which is a different claim and the one that has broken
 * before. Two pages shipped in this rebuild that compiled, typechecked and
 * threw on every open.
 *
 * Four properties no unit test can reach:
 *
 *   1. **The Phase 5 tables are missing in production right now.** `Payment`
 *      exists; `Invoice`, `Refund`, `TuitionPackage` and `LedgerEntry` do not.
 *      So the degraded path is the LIVE path, not a hypothetical: the page must
 *      still show revenue from payments and name the migration for the rest.
 *   2. **"—", never "NaN%" or "₹0.00",** where there is nothing to divide. The
 *      pure functions return null; this checks the renderer does not turn that
 *      back into a number.
 *   3. **The partiality is on screen.** A city breakdown covering four fifths
 *      of the money, presented as complete, is how a city gets closed.
 *   4. **MRR shows the month taught, not the month sold.**
 */

const h = vi.hoisted(() => ({
  payment: vi.fn(),
  // The rate table. INR short-circuits inside `rateFor` and never reaches
  // here, so this only matters for the mixed-currency test.
  fxRate: vi.fn(),
  tuitionPackage: vi.fn(),
  tutorLocation: vi.fn(),
  invoice: vi.fn(),
  refund: vi.fn(),
  ledgerEntry: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    payment: { findMany: h.payment },
    fxRate: { findFirst: h.fxRate },
    tuitionPackage: { findMany: h.tuitionPackage },
    tutorLocation: { findMany: h.tutorLocation },
    invoice: { findMany: h.invoice },
    refund: { findMany: h.refund },
    ledgerEntry: { findMany: h.ledgerEntry },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => viewer.current),
  // By code only. A blanket catch would report "not migrated" for an outage.
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/** `renderToString` mounts no app router; the Ledger's islands call for one. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/finance",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

/** Who is looking. The page's shared reads are keyed by what they may see. */
const viewer = vi.hoisted(() => ({
  current: { staffId: "viewer-1", capabilities: new Set<string>(["money.view", "money.rates"]) },
}));

const Page = (await import("../page")).default;

const D = (value: string) => new Prisma.Decimal(value);

/** React writes `<!-- -->` between adjacent text children. */
async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    status: "paid",
    amount: D("12000.00"),
    currency: "INR",
    paymentMethod: "card",
    studentId: "stu-1",
    tutorId: "t-1",
    tutorName: "Asha R",
    // Every figure on this page converts at the rate that applied when the
    // money arrived, so a payment without a date is a payment that cannot be
    // converted and drops out of the totals.
    paidAt: new Date("2026-11-01T00:00:00.000Z"),
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

const missingTable = () => Object.assign(new Error("relation does not exist"), { code: "P2021" });

// The page shares its reads for a minute, so each case starts a minute after
// the last one and reads its own fixtures.
vi.useFakeTimers({ toFake: ["Date"] });
let clock = Date.UTC(2026, 11, 2);

beforeEach(() => {
  vi.clearAllMocks();
  clock += 61_000;
  vi.setSystemTime(clock);
  h.payment.mockResolvedValue([payment()]);
  h.tuitionPackage.mockResolvedValue([{ paymentId: "pay-1", subject: "Physics" }]);
  h.tutorLocation.mockResolvedValue([{ tutorId: "t-1", cityName: "Gurgaon", priority: 10 }]);
  h.invoice.mockResolvedValue([]);
  h.refund.mockResolvedValue([]);
  h.ledgerEntry.mockResolvedValue([]);
  // No stored rate by default. INR never asks for one, so the ordinary
  // single-currency tests are unaffected; a mixed-currency test supplies its
  // own.
  h.fxRate.mockResolvedValue(null);
});

describe("the page draws", () => {
  it("renders its heading, the metric rail and the revenue breakdown", async () => {
    const html = await render();
    expect(html).toContain("Finance insights");
    expect(html).toContain("Revenue (paid)");
    expect(html).toContain("Collection rate");
    expect(html).toContain("Refund rate");
    expect(html).toContain("LTV per student");
    expect(html).toContain("Gurgaon");
    expect(html).toContain("12,000.00");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });

  it("offers every facet and switches on the query string", async () => {
    const html = await render({ by: "subject" });
    expect(html).toContain("Revenue by subject");
    expect(html).toContain("Physics");
  });

  it("falls back to city rather than trusting an unknown facet from the URL", async () => {
    // `by` reaches a typed facet lookup, so an unchecked value would be a
    // grouping key chosen by the caller.
    const html = await render({ by: "passwordHash" });
    expect(html).toContain("Revenue by city");
  });
});

describe("a missing Phase 5 table degrades, never 500s", () => {
  it("names the migration for each table it cannot read, and still shows revenue", async () => {
    h.invoice.mockRejectedValue(missingTable());
    h.refund.mockRejectedValue(missingTable());
    h.ledgerEntry.mockRejectedValue(missingTable());
    h.tuitionPackage.mockRejectedValue(missingTable());

    const html = await render();

    // The live state of production: payments exist, the rest do not.
    expect(html).toContain("Phase 5 money migration");
    expect(html).toContain("not available on this environment yet");
    expect(html).toContain("12,000.00");
    expect(html).toContain("Gurgaon");
  });

  it("reports a real database failure as itself, not as a missing migration", async () => {
    // Saying "not migrated" for an outage sends somebody to run a migration
    // that was already applied.
    h.invoice.mockRejectedValue(new Error("terminating connection due to administrator command"));
    const html = await render();
    expect(html).toContain("terminating connection");
    expect(html).not.toContain("Phase 5 money migration");
  });
});

describe("nothing to divide reads as nothing, not as zero", () => {
  it("shows an em dash for a collection rate with no invoices issued", async () => {
    const html = await render();
    // "we collect nothing" is a performance claim; "nothing was issued" is not.
    expect(html).not.toContain("NaN");
    expect(html).toContain("0 invoice(s)");
    expect(html).toContain("—");
  });

  it("shows an em dash for LTV when no payment can be attributed to a student", async () => {
    h.payment.mockResolvedValue([payment({ studentId: null })]);
    const html = await render();
    expect(html).toContain("0 student(s)");
    expect(html).not.toContain("NaN");
  });

  it("shows a real 0% once something HAS been issued and none of it paid", async () => {
    h.invoice.mockResolvedValue([
      { status: "issued", amount: D("5000.00"), tax: D("0.00"), dueAt: null },
    ]);
    const html = await render();
    expect(html).toContain("1 invoice(s)");
    expect(html).toContain("0%");
  });
});

describe("partial groupings say so", () => {
  it("names the share of money that carries the facet, and keeps the rest visible", async () => {
    h.payment.mockResolvedValue([
      payment(),
      payment({ id: "pay-2", tutorId: null, tutorName: null, amount: D("4000.00") }),
    ]);
    h.tuitionPackage.mockResolvedValue([]);

    const html = await render();

    expect(html).toContain("This grouping is partial");
    // The unattributed 4,000.00 is a row, not a hidden remainder, so the
    // column still adds up to the 16,000.00 total.
    expect(html).toContain("Not recorded");
    expect(html).toContain("4,000.00");
    expect(html).toContain("16,000.00");
  });

  it("converts a foreign payment into the base currency", async () => {
    /**
     * This used to assert the opposite — that the page rendered in whatever
     * currency was paid. That was the best available answer while the page
     * could not convert, and it was still wrong: with three currencies live
     * the totals added dollars, riyals and rupees together and printed one
     * symbol over the result. On real data that reported Rs 37,032 for about
     * Rs 135,600 of revenue.
     *
     * Now every figure converts at the rate that applied on the day the money
     * arrived. 12,000 USD at 93.8527 is 1,126,232.40 INR.
     */
    h.payment.mockResolvedValue([payment({ currency: "USD" })]);
    h.fxRate.mockResolvedValue({
      currency: "USD",
      rate: D("93.85270000"),
      asOf: new Date("2026-11-01T00:00:00.000Z"),
      source: "test",
    });

    const html = await render();

    // Indian digit grouping: 11,26,232.40, not 1,126,232.40. The page formats
    // through Intl with an en-IN locale, so lakhs are grouped in twos.
    expect(html).toContain("11,26,232.40");
    // Not the raw figure with a rupee sign in front of it, which is the bug.
    expect(html).not.toContain("₹12,000.00");
  });

  it("excludes a payment it has no rate for, and says so", async () => {
    // Two currencies, because the banner that reports this only appears when
    // more than one is in play — a single-currency business has nothing to
    // convert and nothing to warn about.
    //
    // Counting the unconvertible row at face value would be the original bug;
    // dropping it silently would understate the total without admitting it.
    h.payment.mockResolvedValue([
      payment({ id: "pay-inr", currency: "INR", amount: D("5000.00") }),
      payment({ id: "pay-usd", currency: "USD", amount: D("100.00"), studentId: "stu-2" }),
    ]);
    h.fxRate.mockResolvedValue(null);

    const html = await render();

    expect(html).toContain("no exchange rate");
    // The INR row still counts; only the unconvertible one drops out.
    expect(html).toContain("5,000.00");
  });

  it("states where each facet's value actually comes from", async () => {
    const bySource = await render({ by: "source" });
    expect(bySource).toContain("gateway instrument");
    const byCity = await render({ by: "city" });
    expect(byCity).toContain("Payment has no city column");
  });

  it("counts the payments excluded from LTV and says what they are worth", async () => {
    h.payment.mockResolvedValue([payment(), payment({ id: "pay-2", studentId: null, amount: D("9000.00") })]);
    const html = await render();
    expect(html).toContain("9,000.00");
    expect(html).toContain("have no student attached and are excluded");
  });
});

describe("MRR is recognised, not sold", () => {
  it("shows the month the sessions were taught, not the month the package sold", async () => {
    h.ledgerEntry.mockResolvedValue([
      // Sold in September for 20,000.00 ...
      { entryDate: new Date("2026-09-01T09:00:00+05:30"), account: "deferred_revenue", debit: D("0.00"), credit: D("20000.00"), refType: "TuitionPackage" },
      // ... two sessions taught in October at 2,000.00 each.
      { entryDate: new Date("2026-10-04T09:00:00+05:30"), account: "deferred_revenue", debit: D("2000.00"), credit: D("0.00"), refType: "TuitionPackage" },
      { entryDate: new Date("2026-10-11T09:00:00+05:30"), account: "deferred_revenue", debit: D("2000.00"), credit: D("0.00"), refType: "TuitionPackage" },
    ]);

    const html = await render();

    expect(html).toContain("Oct 2026");
    expect(html).toContain("4,000.00");
    // The 20,000.00 appears as the package sold and as the 16,000.00 still
    // deferred — never as a month's revenue.
    expect(html).toContain("20,000.00");
    expect(html).toContain("16,000.00");
    expect(html).not.toContain("Sep 2026");
  });

  it("explains the empty table rather than showing a blank panel", async () => {
    const html = await render();
    expect(html).toContain("No sessions recognised yet");
  });
});

describe("the page's database use", () => {
  it("reads one table at a time, so one refresh cannot hold the whole pool", async () => {
    let inUse = 0;
    let peak = 0;
    const held = (rows: unknown[]) => async () => {
      inUse += 1;
      peak = Math.max(peak, inUse);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inUse -= 1;
      return rows;
    };
    h.payment.mockImplementation(held([payment()]));
    h.tuitionPackage.mockImplementation(held([{ paymentId: "pay-1", subject: "Physics" }]));
    h.tutorLocation.mockImplementation(held([{ tutorId: "t-1", cityName: "Gurgaon", priority: 10 }]));
    h.invoice.mockImplementation(held([]));
    h.refund.mockImplementation(held([]));
    h.ledgerEntry.mockImplementation(held([]));

    expect(await render()).toContain("Gurgaon");
    expect(peak).toBe(1);
  });

  it("reads once a minute, however many viewers refresh or switch facet", async () => {
    await Promise.all([render(), render({ by: "subject" })]);
    expect(await render({ by: "tutor" })).toContain("Asha R");
    expect(h.payment).toHaveBeenCalledTimes(1);
    expect(h.invoice).toHaveBeenCalledTimes(1);
    expect(h.ledgerEntry).toHaveBeenCalledTimes(1);

    vi.setSystemTime(clock + 60_000);
    await render();
    expect(h.payment).toHaveBeenCalledTimes(2);
  });

  it("never serves one viewer's shared read to a viewer with different finance rights", async () => {
    const readOnly = viewer.current;
    // Clear of the read the case above left fresh a second ago.
    clock += 120_000;
    vi.setSystemTime(clock);
    try {
      await render();
      expect(h.payment).toHaveBeenCalledTimes(1);
      viewer.current = { staffId: "finance-1", capabilities: new Set([...readOnly.capabilities, "money.approve"]) };
      await render();
      expect(h.payment).toHaveBeenCalledTimes(2);

      // Rights that are not finance do not split it: same money rights, same read.
      viewer.current = { staffId: "viewer-2", capabilities: new Set([...readOnly.capabilities, "leads.view"]) };
      await render();
      expect(h.payment).toHaveBeenCalledTimes(2);
    } finally {
      viewer.current = readOnly;
    }
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ActivityLogs, BusinessPulse, NeedsAttention, TrendCharts, money } from "../AnalyticsSections";
import type { AdminAnalytics } from "@/lib/admin/analytics";

/**
 * /admin/dashboard is the one admin page with no capability gate — it is
 * everyone's home page, so gating it would lock a viewer out of the console
 * (see EXEMPT in _lib/__tests__/page-gates.test.ts). That exemption only holds
 * while the money on this page is gated section by section: it used to render
 * the revenue totals and the per-order customer names that /admin/payments
 * hides behind money.view, so a viewer read the money by going home.
 *
 * Rendered rather than structural: what matters is that the figures are absent
 * from the output, not that a `showMoney &&` appears in the source. Asserted
 * against `money()`'s own output so the test does not depend on the ICU locale
 * data that happens to be built into the Node running it.
 */

const AMOUNTS = {
  thisMonth: 123456,
  lastMonth: 98765,
  paidTotal: 777777,
  averageOrder: 4242,
  pendingValue: 31337,
  weekly: 54321,
  row: 60606,
} as const;

const CUSTOMER = "Moneyleak Customer";

const analytics: AdminAnalytics = {
  state: "ok",
  error: null,
  degraded: [],
  // A fixed instant, never Date.now(): a snapshot under test must not move.
  generatedAt: "2026-01-05T09:30:00.000Z",
  dbLatencyMs: 12,
  revenue: {
    currency: "INR",
    paidTotal: AMOUNTS.paidTotal,
    paidCount: 9,
    thisMonth: AMOUNTS.thisMonth,
    lastMonth: AMOUNTS.lastMonth,
    pendingCount: 3,
    pendingValue: AMOUNTS.pendingValue,
    failedCount: 1,
    averageOrder: AMOUNTS.averageOrder,
  },
  demand: {
    bookings: [{ key: "requested", count: 4 }],
    bookingsTotal: 11,
    bookingsNext7Days: 2,
    requests: [],
    requestsTotal: 0,
    leads: [{ key: "new", count: 5 }],
    leadsTotal: 7,
  },
  people: {
    students: 40,
    tutors: 16,
    staff: 3,
    newLast7Days: 2,
    newLast30Days: 6,
    studentProfiles: [],
    tutorsAwaitingApproval: 2,
    activeSessions: 1,
  },
  engagement: { conversations: 3, messages: 20, unreadMessages: 4, reviews: [], reviewsPending: 1 },
  content: { blogPosts: [], jobs: 2, jobApplications: [], imports: [], generationJobs: [] },
  queues: [
    { label: "Tutor profiles to approve", count: 2, href: "/admin/tutor-signups", detail: "Waiting to go live", urgent: true },
    { label: "Payments pending", count: 3, href: "/admin/payments", detail: "Started but never completed" },
    { label: "New enquiries", count: 5, href: "/admin/leads", detail: "No reply yet", urgent: true },
  ],
  series: [
    { bucket: "2025-12-29", label: "29 Dec", students: 3, tutors: 1, bookings: 2, revenue: AMOUNTS.weekly },
    { bucket: "2026-01-05", label: "5 Jan", students: 4, tutors: 2, bookings: 1, revenue: 0 },
  ],
  logs: {
    logins: [],
    failedLogins24h: 0,
    signups: [],
    payments: [
      {
        id: "pay-1",
        orderId: "order_leak",
        customerName: CUSTOMER,
        amount: AMOUNTS.row,
        currency: "INR",
        status: "paid",
        tutorName: "A Tutor",
        createdAt: new Date("2026-01-04T10:00:00.000Z"),
      },
    ],
    bookings: [],
    leads: [],
    reviews: [],
  },
};

const sections = (showMoney: boolean) =>
  renderToStaticMarkup(
    <>
      <NeedsAttention analytics={analytics} showMoney={showMoney} />
      <BusinessPulse analytics={analytics} showMoney={showMoney} />
      <TrendCharts analytics={analytics} showMoney={showMoney} />
      <ActivityLogs analytics={analytics} showMoney={showMoney} access={{ signIns: true, leads: true, people: true, seeContacts: true }} />
    </>,
  );

/** Every figure and label that belongs to someone holding money.view. */
const MONEY_TRACES = [
  ...Object.values(AMOUNTS).map((value) => money(value, "INR")),
  CUSTOMER,
  "Revenue this month",
  "Revenue all time",
  "Payments pending",
  "Paid revenue",
  "Payment log",
  "/admin/payments",
];

describe("the dashboard money sections", () => {
  it("renders every figure for a holder of money.view", () => {
    const html = sections(true);
    for (const trace of MONEY_TRACES) expect(html, `${trace} should be visible`).toContain(trace);
  });

  it("omits every figure for staff without money.view", () => {
    const html = sections(false);
    for (const trace of MONEY_TRACES) expect(html, `${trace} leaked to a viewer`).not.toContain(trace);
  });

  it("keeps the non-money dashboard intact, so nobody is tempted to gate the page instead", () => {
    const html = sections(false);
    // A gate that empties the page is indistinguishable from an outage, and the
    // next person to see it "fixes" it by lifting the gate.
    for (const kept of ["Demo bookings", "Students &amp; tutors", "Enquiries", "Unread messages", "Student signups", "Sign-in log"]) {
      expect(html, `${kept} disappeared with the money`).toContain(kept);
    }
    expect(html).toContain("Tutor profiles to approve");
  });

  it("shows zero money figures, rather than zeroes where money was", () => {
    // Omit, never zero: "₹0" reads as "no revenue this month", which is a lie
    // about the business, not a statement about this person's access.
    expect(sections(false)).not.toContain(money(0, "INR"));
  });

  it("resolves the right once in page.tsx and hands it to every money section", () => {
    const source = readFileSync(path.join(__dirname, "..", "page.tsx"), "utf8");
    // Hardcoding showMoney={true} would typecheck perfectly, so the prop types
    // alone cannot hold this line.
    expect(source).toMatch(/const showMoney = await can\("money\.view"\)/);
    expect(source.match(/showMoney=\{showMoney\}/g) ?? []).toHaveLength(4);
  });
});

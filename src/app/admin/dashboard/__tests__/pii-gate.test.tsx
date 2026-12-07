import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ActivityLogs } from "../AnalyticsSections";
import type { AdminAnalytics } from "@/lib/admin/analytics";

/**
 * The dashboard is ungated, so its activity logs gate and mask themselves.
 * A viewer (people.view + leads.view, below lead) must see no raw address and
 * no IP; sign-ins need logs.view.
 */

const at = new Date("2026-01-04T10:00:00.000Z");
const analytics = {
  logs: {
    logins: [{ id: "l1", email: "leaky.login@example.com", success: true, reason: null, ipAddress: "203.0.113.77", createdAt: at }],
    failedLogins24h: 0,
    signups: [{ id: "s1", email: "leaky.signup@example.com", accountType: "student", createdAt: at, status: "active" }],
    payments: [],
    bookings: [{ id: "b1", subject: "Maths", status: "requested", scheduledAt: at, createdAt: at, studentName: "Priya Menon", tutorName: "T" }],
    leads: [{ id: "e1", name: "Rahul Sharma", email: "leaky.lead@example.com", inquiryType: null, status: "new", sourcePage: "/x", createdAt: at }],
    reviews: [],
  },
} as unknown as AdminAnalytics;

const render = (access: Parameters<typeof ActivityLogs>[0]["access"]) =>
  renderToStaticMarkup(<ActivityLogs analytics={analytics} showMoney={false} access={access} />);

describe("dashboard activity logs", () => {
  it("masks contact details and hides sign-ins for a viewer", () => {
    const html = render({ signIns: false, leads: true, people: true, seeContacts: false });
    expect(html).not.toMatch(/leaky\.(login|signup|lead)@/);
    expect(html).not.toContain("203.0.113.77");
    expect(html).not.toContain("Sign-in log");
    expect(html).not.toContain("Sharma");
    expect(html).not.toContain("Menon");
    expect(html).toContain("Enquiry log");
  });

  it("drops the logs whose capability is missing", () => {
    const html = render({ signIns: false, leads: false, people: false, seeContacts: false });
    for (const title of ["Sign-in log", "New accounts", "Demo booking log", "Enquiry log"]) expect(html).not.toContain(title);
  });

  it("shows everything raw to a lead", () => {
    const html = render({ signIns: true, leads: true, people: true, seeContacts: true });
    expect(html).toContain("leaky.lead@example.com");
    expect(html).toContain("203.0.113.77");
  });
});

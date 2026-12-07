import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { ProposalView } from "../../_lib/t2-data";

/**
 * Proposals sent, RENDERED — the one row that names the family.
 *
 * `t2-proposal-contact.test.ts` proves `proposalsSent` puts the contact on a
 * booked proposal and on nothing else. For a while that was all that was true:
 * the data was right and this page never printed it, so a tutor whose pitch
 * was booked read "Booked" and had no way to reach the family. These tests
 * fail if the block is dropped from the row again.
 *
 * The loader is mocked; what is under test is what the page does with a view.
 */
const data = vi.hoisted(() => ({ proposals: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/tutor/proposals",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../_lib/t2-data", () => ({
  tutorContext: async () => ({ tutorId: "t-1" }),
  workCounts: async () => ({ requests: 0, proposals: 1, demos: 0, roles: 0 }),
  proposalsSent: data.proposals,
}));

// The withdraw button's action reaches Prisma. Nothing here presses it.
vi.mock("../../_lib/t2-actions", () => ({ withdrawProposalAction: vi.fn() }));

const Page = (await import("../page")).default;

const SENT = new Date("2026-11-20T10:00:00Z");

function view(over: Partial<ProposalView> & { state: ProposalView["proposal"]["state"] }): ProposalView {
  const { state, ...rest } = over;
  return {
    proposal: { id: `p-${state}`, requestId: "r-1", tutorId: "t-1", state, declineReason: null, history: [] },
    stateLabel: state,
    subjectName: "Physics HL",
    grade: "IB DP Year 1 (Grade 11)",
    areaName: "DLF Phase 5",
    pitch: "I would start with the IA criteria, since that is where most of the marks are.",
    rate: "1200.00",
    currency: "INR",
    slots: [],
    sentAt: SENT,
    viewedAt: null,
    repliedAt: null,
    contact: null,
    ...rest,
  };
}

async function markup(views: ProposalView[]): Promise<string> {
  data.proposals.mockResolvedValue({ state: "ready", proposals: views });
  return renderToStaticMarkup(await Page()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a booked proposal", () => {
  it("shows the family's name, email and phone, each one a link the tutor can use", async () => {
    const html = await markup([
      view({
        state: "booked",
        contact: { name: "Aarav Sharma", email: "aarav@example.com", phone: "+91 98100 00000" },
      }),
    ]);

    expect(html).toContain("How to reach them");
    expect(html).toContain("Aarav Sharma");
    expect(html).toContain('href="mailto:aarav@example.com"');
    // Dialled as digits: the spaces are how the family typed it, not part of the number.
    expect(html).toContain('href="tel:+919810000000"');
    expect(html).toContain("+91 98100 00000");
  });

  it("keeps a family with no phone reachable by email, with no dead tel: link", async () => {
    // An account with no profile has no phone. A `tel:` with nothing after it
    // is a button that does nothing when tapped.
    const html = await markup([
      view({ state: "booked", contact: { name: "Aarav Sharma", email: "aarav@example.com", phone: "" } }),
    ]);

    expect(html).toContain('href="mailto:aarav@example.com"');
    expect(html).not.toContain("tel:");
  });
});

describe("a pitch the family has not booked", () => {
  it("shows no contact block at all", async () => {
    // The loader nulls the contact before booking; the page must not draw an
    // empty "How to reach them" box that reads as a family with no details.
    const html = await markup([view({ state: "sent" }), view({ state: "replied" })]);

    expect(html).not.toContain("How to reach them");
    expect(html).not.toContain("mailto:");
  });
});

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { commissionFor, type CommissionRuleInput } from "@/lib/money/commission";
import type { LedgerRow } from "@/lib/tutor/earnings-ledger";

/**
 * Does the tutor actually get TOLD the rate moved?
 *
 * `commission-display.test.ts` proves the sentence is right. This asks the
 * different question — is it on the page at all. `rateChange` sat fully tested
 * and never rendered for long enough that the dispute it answers was being
 * answered by hand instead, so the test that matters here is the one that
 * fails if the note is dropped from the ledger again.
 *
 * `t4-islands` is mocked: it reaches the server actions, which reach Prisma
 * and `server-only`. Nothing here presses a button.
 */
vi.mock("../t4-islands", () => ({
  DisputeForm: () => null,
  PreferencesForm: () => null,
  PrintButton: () => null,
}));

const { LedgerTable, RateChangeNote } = await import("../t4-view");

function rule(overrides: Partial<CommissionRuleInput> & { id: string }): CommissionRuleInput {
  return {
    scope: "global",
    refId: null,
    percentage: 20,
    flatFee: null,
    appliesTo: "tuition",
    priority: 10,
    effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    ...overrides,
  };
}

/**
 * A row priced the way the real ledger prices one — through `commissionFor`,
 * never by typing a percentage onto a fixture. A hand-built breakdown would
 * let the note pass while disagreeing with the figures beside it.
 */
function row(id: string, earnedAt: string, percentage: number, flatFee: string | null = null): LedgerRow {
  const on = new Date(earnedAt);
  return {
    ...commissionFor("1000.00", [rule({ id: `r-${id}`, percentage, flatFee })], {
      tutorId: "tutor-1",
      citySlug: "gurgaon",
      subject: "physics",
      on,
    }),
    id,
    earnedAt: on,
    studentId: "u1",
    studentName: "Aarav Mehta",
    subject: "Physics HL",
    durationMinutes: 60,
    state: "paid",
    payoutId: null,
  };
}

/** Both months are inside Asia/Kolkata, the zone `monthKey` groups by. */
const NOVEMBER = "2026-11-12T10:00:00.000Z";
const DECEMBER = "2026-12-10T10:00:00.000Z";

describe("RateChangeNote", () => {
  it("names the month and the move when the rate went up", () => {
    render(<RateChangeNote rows={[row("a", NOVEMBER, 20), row("b", DECEMBER, 25)]} currency="INR" />);

    expect(screen.getByText(/December 2026/)).toBeTruthy();
    expect(screen.getByText(/went up from 20% to 25%/)).toBeTruthy();
  });

  it("reports a cut as a cut", () => {
    render(<RateChangeNote rows={[row("a", NOVEMBER, 25), row("b", DECEMBER, 20)]} currency="INR" />);

    expect(screen.getByText(/came down from 25% to 20%/)).toBeTruthy();
  });

  it("renders nothing when the rate held", () => {
    const { container } = render(
      <RateChangeNote rows={[row("a", NOVEMBER, 20), row("b", DECEMBER, 20)]} currency="INR" />,
    );

    expect(container.textContent).toBe("");
  });

  it("renders nothing for a tutor's first month", () => {
    // One month of rows has nothing to be compared against. An empty state is
    // not a change of zero.
    const { container } = render(<RateChangeNote rows={[row("a", DECEMBER, 25)]} currency="INR" />);

    expect(container.textContent).toBe("");
  });

  it("compares the last month taught in, not the last calendar month", () => {
    // A tutor who took November off is still comparing December against
    // October, because that is the figure they remember.
    render(<RateChangeNote rows={[row("a", "2026-10-09T10:00:00.000Z", 20), row("b", DECEMBER, 25)]} currency="INR" />);

    expect(screen.getByText(/went up from 20% to 25%/)).toBeTruthy();
  });

  it("stays quiet when a month holds two rates", () => {
    // A rule that changed mid-December. Picking either rate to put in the
    // sentence would be wrong about half of December's own lines.
    const { container } = render(
      <RateChangeNote
        rows={[row("a", NOVEMBER, 20), row("b", "2026-12-05T10:00:00.000Z", 20), row("c", DECEMBER, 25)]}
        currency="INR"
      />,
    );

    expect(container.textContent).toBe("");
  });

  it("carries the direction in words, not only in colour", () => {
    // The orange is `--ac-warn`, which is text-safe — but a tutor using a
    // screen reader or a greyscale display gets nothing from it, so the
    // sentence has to say which way the rate went on its own.
    render(<RateChangeNote rows={[row("a", NOVEMBER, 20), row("b", DECEMBER, 25)]} currency="INR" />);

    expect(screen.getByText(/went up/).textContent).toMatch(/went up/);
  });
});

describe("the ledger carries the note", () => {
  const rows = [row("a", NOVEMBER, 20), row("b", DECEMBER, 25)];

  it("shows it above the lines on the dashboard", () => {
    render(<LedgerTable rows={rows} currency="INR" />);

    expect(screen.getByText(/went up from 20% to 25%/)).toBeTruthy();
  });

  it("leaves it off a printed statement", () => {
    // `showDispute={false}` means "this is a document". A note comparing two
    // months has no place on one that settles a single payout period.
    render(<LedgerTable rows={rows} currency="INR" showDispute={false} />);

    expect(screen.queryByText(/went up from/)).toBeNull();
  });
});

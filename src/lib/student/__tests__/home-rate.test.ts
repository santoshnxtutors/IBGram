/**
 * The `rate` row in the student Home work column (`needsYou`, §4.4).
 *
 * This row used to be built from the demo bookings, which carry no review, so
 * it could never leave: a student rated the class, came back to Home, and was
 * asked again. S1's "resolved items disappear" rule is the one that decides
 * whether the column is trusted at all, so what is pinned here is the
 * resolution, not the wording.
 */

import { describe, expect, it } from "vitest";

import { needsYou } from "@/lib/student/home";

const NOW = Date.parse("2026-03-04T10:00:00Z");

const BARE = { requests: [], profile: null, unread: 0, now: NOW } as const;

const done = (id: string, scheduledAt: string, over: { reviewed?: boolean; status?: string } = {}) => ({
  id,
  subject: "Mathematics AA HL",
  scheduledAt,
  status: over.status ?? "completed",
  tutorName: "Priya Menon",
  reviewed: over.reviewed ?? false,
});

const rate = (input: Parameters<typeof needsYou>[0]) =>
  needsYou(input).filter((item) => item.kind === "rate");

describe("needsYou — rate", () => {
  it("asks nothing when the caller has not read the reviews", () => {
    // Omitted is "we do not know", the same rule as `outstandingInvoices`. A
    // rate row raised on a guess is exactly the row that never went away.
    expect(rate({ ...BARE })).toEqual([]);
    expect(rate({ ...BARE, classes: null })).toEqual([]);
  });

  it("drops a class the moment it has been reviewed", () => {
    const rows = rate({
      ...BARE,
      classes: [done("a", "2026-03-01T10:00:00Z", { reviewed: true }), done("b", "2026-03-02T10:00:00Z")],
    });

    expect(rows.map((row) => row.id)).toEqual(["rate-b"]);
    // The link names the class, so the Classes page opens the prompt it promised.
    expect(rows[0]?.href).toBe("/student/schedule?rate=b");
  });

  it("only asks about a class that was delivered", () => {
    // A cancelled or a still-scheduled class has nothing to rate yet.
    expect(
      rate({
        ...BARE,
        classes: [
          done("a", "2026-03-01T10:00:00Z", { status: "cancelled" }),
          done("b", "2026-03-09T10:00:00Z", { status: "scheduled" }),
        ],
      }),
    ).toEqual([]);
  });

  it("asks about two at most, oldest first", () => {
    // A student back after a month must not get a column of rating prompts
    // that buries the demo still waiting on them.
    const rows = rate({
      ...BARE,
      classes: [
        done("c", "2026-03-03T10:00:00Z"),
        done("a", "2026-03-01T10:00:00Z"),
        done("b", "2026-03-02T10:00:00Z"),
      ],
    });

    expect(rows.map((row) => row.id)).toEqual(["rate-a", "rate-b"]);
  });
});

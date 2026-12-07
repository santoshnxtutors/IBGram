import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { tutorDigestLines } = await import("../digest");

/**
 * What the tutor's weekly digest says.
 *
 * The sentences themselves are `weeklyDigest` from the standing page and are
 * tested beside it. What is tested here is what this module feeds it: which
 * classes count, how money from more than one currency is shown, and the
 * to-do items only the email carries.
 */

type Week = Parameters<typeof tutorDigestLines>[0];

const QUIET: Week = { sessions: [], payouts: [], newRequests: 0, stillToMove: 0, unmarked: 0 };

describe("tutorDigestLines", () => {
  it("says a quiet week in the dashboard's own words", () => {
    expect(tutorDigestLines(QUIET)).toEqual(["You taught no classes in the last seven days."]);
  });

  it("never adds two currencies together", () => {
    // A tutor paid in rupees and dirhams has two totals. Summing the numbers
    // and labelling them with the first currency — what a single running
    // total would do — prints a figure nobody was paid.
    const lines = tutorDigestLines({
      ...QUIET,
      payouts: [
        { net: "1000.00", currency: "INR" },
        { net: "234.50", currency: "INR" },
        { net: "500.00", currency: "AED" },
      ],
    });

    const earned = lines.find((line) => line.endsWith("earned."));
    expect(earned).toBeDefined();
    expect(earned).toMatch(/^₹1,234\.50 \+ AED/);
    expect(earned).toMatch(/500\.00 earned\.$/);
  });

  it("asks for paperwork only on classes that were taught", () => {
    // A cancelled class has no register to mark and no lesson to note.
    const lines = tutorDigestLines({
      ...QUIET,
      sessions: [
        { status: "completed", registered: false, noted: false },
        { status: "completed", registered: true, noted: true },
        { status: "cancelled", registered: false, noted: false },
      ],
    });

    expect(lines).toEqual([
      "2 classes taught.",
      "1 cancelled or missed.",
      "1 class still needs a register",
      "1 class still needs a lesson note",
    ]);
  });

  it("says when a class from last week was never closed, instead of only 'no classes taught'", () => {
    // Found on real data: the newest class on the platform was past and still
    // "scheduled". The family's digest says "not yet updated by the tutor";
    // the tutor's said "You taught no classes", which hid the to-do.
    const lines = tutorDigestLines({ ...QUIET, sessions: [{ status: "scheduled", registered: false, noted: false }] });

    expect(lines).toEqual([
      "You taught no classes in the last seven days.",
      "1 class from last week is still marked as scheduled",
    ]);
  });

  it("carries the student asks and the unmarked homework, with one and many right", () => {
    const lines = tutorDigestLines({ ...QUIET, newRequests: 1, stillToMove: 2, unmarked: 1 });

    expect(lines).toContain("1 new request came in.");
    expect(lines).toContain("2 classes students asked to move are still at their old time");
    expect(lines).toContain("1 homework submission is waiting for a mark");
  });

  it("drops a to-do whose count is zero, so a clean week asks for nothing", () => {
    const lines = tutorDigestLines({ ...QUIET, sessions: [{ status: "completed", registered: true, noted: true }] });
    expect(lines).toEqual(["1 class taught."]);
  });
});

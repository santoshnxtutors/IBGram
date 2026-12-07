import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { studentDigestEmail, studentDigestLines } = await import("../digest");

/**
 * What the student's weekly digest says.
 *
 * The email goes to a family who may never open the dashboard, so it is the
 * one place where a wrong sentence cannot be corrected by the page around it.
 * Three things matter and each has a describe: a quiet week is said in words
 * rather than noughts, nothing is counted twice or claimed without a
 * measurement, and every time is stated in the family's own zone with the zone
 * named.
 */

type Week = Parameters<typeof studentDigestLines>[0];

const QUIET: Week = { held: [], marks: [], graded: [], ahead: [], due: [] };

/** Wednesday 2 December 2026, 11:00 UTC — 4:30 PM in India, 3:00 PM in Dubai. */
const WEDNESDAY = new Date("2026-12-02T11:00:00.000Z");

describe("a quiet week", () => {
  it("is two sentences, not a column of zeros", () => {
    expect(studentDigestLines(QUIET, "Asia/Kolkata")).toEqual([
      "No classes last week.",
      "Nothing booked for the week ahead.",
    ]);
  });

  it("leaves attendance out when nothing was marked, rather than printing 0%", () => {
    // `attendanceRate` is null with no marks, and only "excused" marks are
    // not evidence either way. 0% would tell a parent their child missed
    // every class.
    const lines = studentDigestLines({ ...QUIET, marks: [{ status: "excused" }] }, "Asia/Kolkata");
    expect(lines.join(" ")).not.toMatch(/attendance/i);
  });

  it("does show 0% when the register really says absent — that is a measurement", () => {
    const lines = studentDigestLines(
      { ...QUIET, held: [{ status: "completed" }], marks: [{ status: "absent" }] },
      "Asia/Kolkata",
    );
    expect(lines).toContain("Attendance last week: 0%.");
  });
});

describe("last week", () => {
  it("counts a rescheduled class once, through its replacement", () => {
    // The old row stays as history with status "rescheduled" and the new time
    // is a row of its own. Counting both reports one class as two.
    const lines = studentDigestLines(
      { ...QUIET, held: [{ status: "rescheduled" }, { status: "completed" }] },
      "Asia/Kolkata",
    );
    expect(lines[0]).toBe("1 class last week: 1 completed.");
  });

  it("names a past class nobody closed instead of a total that does not add up", () => {
    const lines = studentDigestLines(
      { ...QUIET, held: [{ status: "completed" }, { status: "no_show" }, { status: "scheduled" }] },
      "Asia/Kolkata",
    );
    expect(lines[0]).toBe("3 classes last week: 1 completed, 1 missed, 1 not yet updated by the tutor.");
  });

  it("shows a mark, and says so when the tutor left feedback without one", () => {
    const lines = studentDigestLines(
      {
        ...QUIET,
        graded: [
          { subject: "IB DP Physics HL", mark: "6/7" },
          { subject: "IB DP Chemistry SL", mark: null },
        ],
      },
      "Asia/Kolkata",
    );
    expect(lines).toContain("Homework marked: IB DP Physics HL (6/7), IB DP Chemistry SL (feedback, no mark).");
  });
});

describe("the week ahead", () => {
  it("states each class in the family's own zone, with the zone named", () => {
    // The business teaches Gulf families from India: the same instant is
    // 4:30 PM in one zone and 3:00 PM in the other, and an email that drops
    // the zone is how a family turns up an hour and a half off.
    const row = { subject: "IB DP Physics HL", scheduledAt: WEDNESDAY, tutorName: "Dr Meera Rao" };

    const india = studentDigestLines({ ...QUIET, ahead: [row] }, "Asia/Kolkata");
    const dubai = studentDigestLines({ ...QUIET, ahead: [row] }, "Asia/Dubai");

    expect(india).toContain("Coming up: IB DP Physics HL with Dr Meera Rao — Wed, 2 Dec 2026, 4:30 PM IST.");
    expect(dubai.join(" ")).toMatch(/Wed, 2 Dec 2026, 3:00 PM (GST|GMT\+4)\./);
  });

  it("lists five classes and counts the rest, because a digest is not a timetable", () => {
    const ahead = Array.from({ length: 7 }, () => ({ subject: "Maths", scheduledAt: WEDNESDAY, tutorName: null }));
    const lines = studentDigestLines({ ...QUIET, ahead }, "Asia/Kolkata");

    expect(lines.filter((line) => line.startsWith("Coming up:"))).toHaveLength(5);
    expect(lines).toContain("And 2 more booked.");
    // No tutor name is no "with", rather than "with null".
    expect(lines.find((line) => line.startsWith("Coming up:"))).toMatch(/^Coming up: Maths — /);
  });

  it("lists homework due with its deadline", () => {
    const lines = studentDigestLines(
      { ...QUIET, due: [{ subject: "IB DP Physics HL", dueAt: WEDNESDAY }] },
      "Asia/Kolkata",
    );
    expect(lines).toContain("Homework due: IB DP Physics HL — Wed, 2 Dec 2026, 4:30 PM IST.");
  });
});

describe("the built-in email", () => {
  it("escapes what the lines carry, because a subject or a mark is typed by a tutor", () => {
    const body = studentDigestEmail({ name: "Aarav Shah", weekOf: "30 November 2026", summary: "Maths <b>& Physics" });

    expect(body.html).toContain("Maths &lt;b&gt;&amp; Physics");
    expect(body.html).not.toContain("<b>&");
    expect(body.subject).toBe("Your IB Gram week — 30 November 2026");
    expect(body.text).toMatch(/^Hi Aarav,/);
  });

  it("says why it arrived and where to stop it", () => {
    // It is sent because of one switch the reader chose. An email that does
    // not say which switch reads as spam, and gets reported as spam.
    const body = studentDigestEmail({ summary: "No classes last week." });
    expect(body.text).toMatch(/notification settings/);
    expect(body.text).toMatch(/Switch it off/);
  });
});

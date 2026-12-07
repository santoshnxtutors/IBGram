import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  UNCERTAIN_ABOVE_REJOINS,
  proposeAttendance,
  proposeRoomAttendance,
  type PresenceRecord,
} from "../attendance";
import { attendanceEvidence } from "../recap";

/**
 * Attendance confirmed from the room, and the evidence the tutor confirms it
 * against.
 *
 * `attendance.ts` already decides what the room *suggests* and is tested in
 * `attendance.test.ts`. This file tests the thing T6 adds: the evidence model
 * the confirm control renders, and the named case from the plan —
 * **attendance proposed from four reconnects is ONE attendance, not four.**
 *
 * `StudioParticipant.rejoinCount` exists for exactly that: a count on one row,
 * so a line that dropped four times produces one proposal carrying `rejoins:
 * 4`, never four proposals. Without it a dropped student is indistinguishable
 * from a student who left and came back, and one of those is a refund
 * conversation.
 *
 * The other property under test is that the room refuses to guess. Confirming
 * attendance runs `markAttendanceAction`, which moves the family's package
 * balance and writes a tutor earnings row, so a pre-filled mark is a
 * money-moving default. Where the timeline cannot be read honestly, `prefill`
 * is null and the tutor picks.
 */

const SESSION = { scheduledAt: new Date("2026-11-12T10:00:00Z"), durationMinutes: 60 };
const NOW = new Date("2026-11-12T11:00:00Z");

function record(over: Partial<PresenceRecord> = {}): PresenceRecord {
  return {
    userId: "u-student",
    role: "student",
    joinedAt: new Date("2026-11-12T10:00:00Z"),
    leftAt: new Date("2026-11-12T11:00:00Z"),
    rejoinCount: 0,
    connectedSeconds: 60 * 60,
    ...over,
  };
}

function evidenceFor(over: Partial<PresenceRecord> = {}) {
  const presence = record(over);
  return attendanceEvidence(presence, proposeAttendance(presence, SESSION, NOW), NOW);
}

describe("attendance proposed from four reconnects is one attendance, not four", () => {
  it("produces a single row for a line that dropped four times", () => {
    const rows = proposeRoomAttendance([record({ rejoinCount: 4 })], SESSION, NOW);

    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe("u-student");
    expect(rows[0]!.rejoins).toBe(4);
  });

  it("carries the reconnect count into the evidence the tutor reads", () => {
    // Shown as a fact, never as a fault: the tutor is confirming that one
    // person was in a lesson with a bad line, not marking four attendances.
    expect(evidenceFor({ rejoinCount: 4 }).rejoins).toBe(4);
  });

  it("pre-fills nothing when the line never held", () => {
    const evidence = evidenceFor({ rejoinCount: UNCERTAIN_ABOVE_REJOINS + 1 });

    expect(evidence.prefill).toBeNull();
    expect(evidence.reasons.join(" ")).toMatch(/mark this one by hand/i);
  });

  it("still pre-fills a clean session, so the ordinary case is one tap", () => {
    expect(evidenceFor().prefill).toBe("present");
  });

  it("counts one person once however many rows a group class has", () => {
    const rows = proposeRoomAttendance(
      [
        record({ userId: "u-tutor", role: "tutor" }),
        record({ userId: "u-a", rejoinCount: 4 }),
        record({ userId: "u-b" }),
      ],
      SESSION,
      NOW,
    );

    expect(rows.map((row) => row.userId)).toEqual(["u-tutor", "u-a", "u-b"]);
  });
});

describe("the evidence shown beside a proposed mark", () => {
  it("carries the four facts a tutor needs to confirm rather than guess", () => {
    const evidence = evidenceFor({
      joinedAt: new Date("2026-11-12T10:02:00Z"),
      leftAt: new Date("2026-11-12T10:58:00Z"),
      connectedSeconds: 56 * 60,
      rejoinCount: 1,
    });

    expect(evidence.joinedAt?.toISOString()).toBe("2026-11-12T10:02:00.000Z");
    expect(evidence.leftAt?.toISOString()).toBe("2026-11-12T10:58:00.000Z");
    expect(evidence.presentMinutes).toBe(56);
    expect(evidence.rejoins).toBe(1);
  });

  it("prefers measured connected time over the time between join and leave", () => {
    /**
     * The case the whole module exists for. A student joins, loses the line
     * for forty minutes and rejoins for the last two: join→leave says a full
     * hour, and the measured figure says twenty-two minutes. Billing an hour
     * off the wrong number is the dispute.
     */
    const evidence = evidenceFor({
      joinedAt: new Date("2026-11-12T10:00:00Z"),
      leftAt: new Date("2026-11-12T11:00:00Z"),
      connectedSeconds: 22 * 60,
      rejoinCount: 1,
    });

    expect(evidence.presentMinutes).toBe(22);
    expect(evidence.coveragePercent).toBeLessThan(50);
  });

  it("measures up to now for somebody still in the room", () => {
    const evidence = evidenceFor({
      leftAt: null,
      connectedSeconds: null,
      joinedAt: new Date("2026-11-12T10:30:00Z"),
    });

    expect(evidence.leftAt).toBeNull();
    expect(evidence.presentMinutes).toBe(30);
  });

  it("says nothing at all about somebody the room never saw", () => {
    const evidence = evidenceFor({ joinedAt: null, leftAt: null, connectedSeconds: null });

    expect(evidence.joinedAt).toBeNull();
    expect(evidence.presentMinutes).toBe(0);
    expect(evidence.prefill).toBe("absent");
    expect(evidence.reasons.join(" ")).toMatch(/never saw/i);
  });

  it("refuses to pre-fill a partial attendance, which no mark means", () => {
    /**
     * Twenty of sixty minutes is "partial" to the room and nothing at all to
     * the ledger, whose four marks are present, late, absent and excused.
     * Choosing between "late" and "absent" on the tutor's behalf would be
     * choosing whether the family is billed. It stays blank.
     */
    const presence = record({ connectedSeconds: 20 * 60 });
    const proposal = proposeAttendance(presence, SESSION, NOW);

    expect(proposal.status).toBe("partial");
    expect(attendanceEvidence(presence, proposal, NOW).prefill).toBeNull();
  });

  it("pre-fills late for somebody who simply arrived late", () => {
    const evidence = evidenceFor({
      joinedAt: new Date("2026-11-12T10:12:00Z"),
      connectedSeconds: 48 * 60,
    });

    expect(evidence.prefill).toBe("late");
    expect(evidence.reasons.join(" ")).toMatch(/12 minute/);
  });

  it("repeats the proposal's own sentences rather than writing new ones", () => {
    const presence = record({ rejoinCount: 2, connectedSeconds: 55 * 60 });
    const proposal = proposeAttendance(presence, SESSION, NOW);

    expect(attendanceEvidence(presence, proposal, NOW).reasons).toEqual(proposal.evidence);
  });
});

describe("nothing in this surface scores a tutor's connection", () => {
  it("never reads connectionGrade", () => {
    /**
     * `connectionGrade` is recorded so "the class was unwatchable" has
     * evidence attached. It measures a tutor's ISP, not their teaching, and
     * `adminplan.md` Phase 11 is explicit that it must never be scored against
     * them. The guarantee is that none of the T6 code reads the column.
     */
    const files = [
      "src/lib/studio/recap.ts",
      "src/app/(dashboard)/studio/[sessionId]/note-actions.ts",
      "src/app/(dashboard)/studio/[sessionId]/AttendanceConfirm.tsx",
      "src/app/(dashboard)/studio/[sessionId]/Recap.tsx",
      "src/app/(dashboard)/studio/[sessionId]/InRoomNote.tsx",
    ];

    for (const file of files) {
      const text = readFileSync(path.join(process.cwd(), file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(text, `${file} reads connectionGrade`).not.toContain("connectionGrade");
    }
  });

  it("never writes attendance without a confirmation", () => {
    // The one write path is `confirmAttendanceAction`, and it is the only
    // place in T6 that reaches `markAttendanceAction`. A loader that wrote a
    // mark would move money on an inference.
    const text = readFileSync(
      path.join(process.cwd(), "src/app/(dashboard)/studio/[sessionId]/note-actions.ts"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");

    const loader = text.slice(
      text.indexOf("export async function loadAttendanceProposalAction"),
      text.indexOf("export async function confirmAttendanceAction"),
    );

    expect(loader).not.toContain("markAttendanceAction");
    expect(loader).not.toContain("prisma.attendance.create");
    expect(loader).not.toContain("prisma.attendance.upsert");
  });
});

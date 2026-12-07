import { describe, expect, it } from "vitest";

import type { RosterEntry } from "@/lib/tutor/roster-scope";

import {
  BROADCAST_MAX_RECIPIENTS,
  BROADCAST_MIN_BODY,
  MIN_RANK_PEERS,
  PARENT_CONTACT_CONSENT_KINDS,
  attendanceTrack,
  averageMark,
  broadcastProblem,
  broadcastRecipients,
  groupNotifications,
  hasParentContactConsent,
  rankSentence,
  relationshipFor,
  supportWindowSentence,
  trackRatio,
  weeklyDigest,
  type NotificationRow,
} from "../t5-view";

const NOW = Date.parse("2026-11-13T09:00:00.000Z");

function entry(over: Partial<RosterEntry> = {}): RosterEntry {
  return {
    id: "stu_1",
    displayName: "Aarav Mehta",
    subject: "Physics HL",
    status: "active",
    readOnly: false,
    lastSessionAt: null,
    nextSessionAt: null,
    sessionsRemaining: null,
    band: null,
    parentContact: null,
    parentContactWithheld: null,
    ...over,
  };
}

/* -------------------------------------------------------------------------- */

describe("parent contact consent", () => {
  it("is refused when there is no consent record at all", () => {
    expect(hasParentContactConsent([])).toBe(false);
    expect(hasParentContactConsent(null)).toBe(false);
    expect(hasParentContactConsent(undefined)).toBe(false);
  });

  it("accepts a granted, unrevoked record of a recognised kind", () => {
    expect(hasParentContactConsent([{ kind: "parent-contact", granted: true, revokedAt: null }])).toBe(true);
    expect(hasParentContactConsent([{ kind: "parent-for-minor", granted: true }])).toBe(true);
  });

  it("refuses a WITHDRAWN consent, which is still a row in the table", () => {
    expect(
      hasParentContactConsent([{ kind: "parent-contact", granted: true, revokedAt: new Date("2026-10-01") }]),
    ).toBe(false);
  });

  it("refuses a record that was never granted", () => {
    expect(hasParentContactConsent([{ kind: "parent-contact", granted: false, revokedAt: null }])).toBe(false);
  });

  it("refuses consent to something else — processing and marketing are not permission to hand a tutor a phone number", () => {
    expect(hasParentContactConsent([{ kind: "data-processing", granted: true, revokedAt: null }])).toBe(false);
    expect(hasParentContactConsent([{ kind: "marketing", granted: true, revokedAt: null }])).toBe(false);
    expect(hasParentContactConsent([{ kind: "recording", granted: true, revokedAt: null }])).toBe(false);
  });

  it("keeps the widening decision in one named constant", () => {
    expect([...PARENT_CONTACT_CONSENT_KINDS]).toEqual(["parent-contact", "parent-for-minor"]);
    expect(PARENT_CONTACT_CONSENT_KINDS).not.toContain("data-processing");
  });

  it("takes one good record out of several bad ones", () => {
    expect(
      hasParentContactConsent([
        { kind: "marketing", granted: true, revokedAt: null },
        { kind: "parent-contact", granted: false, revokedAt: null },
        { kind: "parent-contact", granted: true, revokedAt: null },
      ]),
    ).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */

describe("attendanceTrack", () => {
  it("keeps a tally, so 'nobody has marked it' is not the same number as 'missed everything'", () => {
    expect(attendanceTrack([])).toEqual({ n: 0, of: 0 });
    expect(attendanceTrack([{ status: "absent" }, { status: "absent" }])).toEqual({ n: 0, of: 2 });
  });

  it("counts a late arrival as attended — the student was in the room", () => {
    expect(attendanceTrack([{ status: "present" }, { status: "late" }, { status: "absent" }])).toEqual({ n: 2, of: 3 });
  });

  it("leaves an excused absence out of the denominator entirely", () => {
    expect(attendanceTrack([{ status: "present" }, { status: "excused" }])).toEqual({ n: 1, of: 1 });
  });

  it("is not fooled by casing or padding from the column", () => {
    expect(attendanceTrack([{ status: " Present " }, { status: "LATE" }])).toEqual({ n: 2, of: 2 });
  });

  it("turns an unmeasured tally into null, never into 0%", () => {
    expect(trackRatio({ n: 0, of: 0 })).toBeNull();
    expect(trackRatio({ n: 0, of: 4 })).toBe(0);
    expect(trackRatio({ n: 3, of: 4 })).toBe(0.75);
  });
});

/* -------------------------------------------------------------------------- */

describe("relationshipFor", () => {
  it("is active with a class still to come", () => {
    expect(relationshipFor({ nextSessionAt: new Date(NOW + 86_400_000), sessionsRemaining: 0 }, NOW)).toBe("active");
  });

  it("is active between terms when sessions are still in hand", () => {
    expect(relationshipFor({ nextSessionAt: null, sessionsRemaining: 4 }, NOW)).toBe("active");
  });

  it("is past with no future class and nothing left", () => {
    expect(relationshipFor({ nextSessionAt: new Date(NOW - 86_400_000), sessionsRemaining: 0 }, NOW)).toBe("past");
    expect(relationshipFor({}, NOW)).toBe("past");
  });

  it("reads an unparseable date as past, which is the read-only direction", () => {
    expect(relationshipFor({ nextSessionAt: new Date("nonsense"), sessionsRemaining: null }, NOW)).toBe("past");
  });
});

/* -------------------------------------------------------------------------- */

describe("averageMark", () => {
  it("is null when no lesson note recorded one", () => {
    expect(averageMark([])).toBeNull();
    expect(averageMark([null, undefined])).toBeNull();
  });

  it("averages only the marks that exist, to one decimal", () => {
    expect(averageMark([4, 5, null, 4])).toEqual({ value: 4.3, count: 3 });
  });
});

/* -------------------------------------------------------------------------- */

describe("broadcastRecipients", () => {
  const rows = [
    entry({ id: "a", status: "active", subject: "Physics HL" }),
    entry({ id: "b", status: "active", subject: "Maths AA" }),
    entry({ id: "c", status: "past", readOnly: true, subject: "Physics HL" }),
  ];

  it("defaults 'active' to the students still being taught", () => {
    expect(broadcastRecipients(rows, { filter: "active" }).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("includes past students only on an explicit 'everyone'", () => {
    expect(broadcastRecipients(rows, { filter: "all" }).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("filters by subject, and never picks up a past student doing that subject", () => {
    expect(broadcastRecipients(rows, { filter: "subject", subjectName: "physics hl" }).map((r) => r.id)).toEqual(["a"]);
  });

  it("sends to nobody rather than everybody when the subject is blank", () => {
    expect(broadcastRecipients(rows, { filter: "subject", subjectName: "" })).toEqual([]);
    expect(broadcastRecipients(rows, { filter: "subject", subjectName: null })).toEqual([]);
  });

  it("cannot widen an empty roster into an audience", () => {
    expect(broadcastRecipients([], { filter: "all" })).toEqual([]);
  });
});

describe("broadcastProblem", () => {
  const good = { subject: "Homework", body: "x".repeat(BROADCAST_MIN_BODY), filter: "active" as const };

  it("passes a complete draft with recipients", () => {
    expect(broadcastProblem(good, 3)).toBeNull();
  });

  it("refuses an empty subject, in words the sender can act on", () => {
    expect(broadcastProblem({ ...good, subject: "  " }, 3)).toMatch(/subject/i);
  });

  it("refuses a message shorter than the floor", () => {
    expect(broadcastProblem({ ...good, body: "ok" }, 3)).toContain(String(BROADCAST_MIN_BODY));
  });

  it("refuses a send to nobody", () => {
    expect(broadcastProblem(good, 0)).toMatch(/nothing to send/i);
  });

  it("refuses an audience over the volume guard's ceiling rather than letting it be truncated silently", () => {
    const problem = broadcastProblem(good, BROADCAST_MAX_RECIPIENTS + 1);
    expect(problem).toContain(String(BROADCAST_MAX_RECIPIENTS));
  });

  it("refuses a subject filter with no subject chosen", () => {
    expect(broadcastProblem({ ...good, filter: "subject", subjectName: "" }, 3)).toMatch(/subject/i);
  });
});

/* -------------------------------------------------------------------------- */

describe("groupNotifications", () => {
  const at = (iso: string) => new Date(iso);
  const rows: NotificationRow[] = [
    { id: "1", kind: "class.cancelled", title: "Class cancelled", body: null, href: null, priority: "normal", readAt: at("2026-11-12T10:00:00Z"), createdAt: at("2026-11-12T09:00:00Z") },
    { id: "2", kind: "payout.paid", title: "Payout paid", body: null, href: null, priority: "normal", readAt: null, createdAt: at("2026-11-11T09:00:00Z") },
    { id: "3", kind: "class.reminder", title: "Class at 4pm", body: null, href: null, priority: "normal", readAt: at("2026-11-10T10:00:00Z"), createdAt: at("2026-11-10T09:00:00Z") },
  ];

  it("groups on the dotted prefix, not on the day it arrived", () => {
    const groups = groupNotifications(rows);
    expect(groups.map((g) => g.key).sort()).toEqual(["class", "payout"]);
    expect(groups.find((g) => g.key === "class")!.items).toHaveLength(2);
  });

  it("puts the group with something unread first — that is the only reason the bell is lit", () => {
    expect(groupNotifications(rows)[0]!.key).toBe("payout");
  });

  it("counts unread per group", () => {
    const groups = groupNotifications(rows);
    expect(groups.find((g) => g.key === "payout")!.unread).toBe(1);
    expect(groups.find((g) => g.key === "class")!.unread).toBe(0);
  });

  it("takes its human names from the catalogue the caller passes, and falls back readably", () => {
    const groups = groupNotifications(rows, { class: "Classes" });
    expect(groups.find((g) => g.key === "class")!.label).toBe("Classes");
    expect(groups.find((g) => g.key === "payout")!.label).toBe("Payout");
  });

  it("returns nothing for nothing", () => {
    expect(groupNotifications([])).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */

describe("weeklyDigest", () => {
  const empty = { classesTaught: 0, classesCancelled: 0, earnedDisplay: null, newRequests: 0, needsYou: [] };

  it("says a quiet week in a sentence instead of printing a column of noughts", () => {
    const lines = weeklyDigest(empty);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.text).toMatch(/no classes/i);
  });

  it("leads with the facts and puts the demands last", () => {
    const lines = weeklyDigest({
      classesTaught: 6,
      classesCancelled: 1,
      earnedDisplay: "₹12,000.00",
      newRequests: 2,
      needsYou: [{ label: "classes still need a register", href: "/tutor/schedule", count: 3 }],
    });
    expect(lines.map((l) => l.tone)).toEqual(["fact", "fact", "fact", "fact", "action"]);
    expect(lines[0]!.text).toBe("6 classes taught.");
    expect(lines.at(-1)!.text).toBe("3 classes still need a register");
  });

  it("never renders a money figure it was not given", () => {
    expect(weeklyDigest({ ...empty, classesTaught: 2 }).some((l) => /earned/.test(l.text))).toBe(false);
  });

  it("drops an action whose count is zero", () => {
    const lines = weeklyDigest({ ...empty, classesTaught: 1, needsYou: [{ label: "x", href: "/y", count: 0 }] });
    expect(lines.every((l) => l.tone === "fact")).toBe(true);
  });

  it("gets the singular right — '1 class taught', not '1 classes'", () => {
    expect(weeklyDigest({ ...empty, classesTaught: 1 })[0]!.text).toBe("1 class taught.");
  });
});

/* -------------------------------------------------------------------------- */

describe("rankSentence", () => {
  it("refuses to rank against a handful of peers, and says why", () => {
    const sentence = rankSentence(1, MIN_RANK_PEERS - 1, "Physics HL in Gurgaon");
    expect(sentence).toMatch(/too few/i);
    expect(sentence).not.toMatch(/1st/);
  });

  it("gives a position and a percentile once the pool is big enough", () => {
    expect(rankSentence(4, 31, "Physics HL in Gurgaon")).toBe("4th of 31 Physics HL in Gurgaon tutors — top 13%.");
  });

  it("gets the awkward ordinals right", () => {
    expect(rankSentence(1, 20, "x")).toMatch(/^1st /);
    expect(rankSentence(2, 20, "x")).toMatch(/^2nd /);
    expect(rankSentence(3, 20, "x")).toMatch(/^3rd /);
    expect(rankSentence(11, 20, "x")).toMatch(/^11th /);
    expect(rankSentence(13, 20, "x")).toMatch(/^13th /);
    expect(rankSentence(21, 40, "x")).toMatch(/^21st /);
  });

  it("never claims top 0%", () => {
    expect(rankSentence(1, 400, "x")).toContain("top 1%");
  });
});

/* -------------------------------------------------------------------------- */

describe("supportWindowSentence", () => {
  it("quotes the window it is given, in hours", () => {
    expect(supportWindowSentence(240)).toContain("4 working hours");
  });

  it("never promises a window of zero", () => {
    expect(supportWindowSentence(0)).toContain("1 working hours");
  });
});

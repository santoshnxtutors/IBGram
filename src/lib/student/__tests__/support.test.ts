import { describe, expect, it } from "vitest";

import {
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  STUDENT_POST_REFUSAL_MESSAGES,
  SUPPORT_RESPONSE_WINDOW_HOURS,
  isStudentViewerRole,
  parseReport,
  postRefusal,
  redactContact,
  screensContact,
  supportThreadDraft,
  supportThreadFor,
  visibleThreads,
  type StudentPostRefusal,
  type StudentThread,
  type StudentViewer,
  type SupportThread,
} from "../support";

/**
 * §S4's rules, tested from the deny side first.
 *
 * Every access rule here is tested in BOTH directions, because a test that
 * only walks the allowed path passes exactly as happily when the rule is
 * `return true` — and the rule that fails open is the one that puts a parent
 * inside a conversation they were never given.
 */

const STUDENT = "u-student";
const TUTOR = "u-tutor";
const PARENT = "u-parent";
const OPS = "u-ops";

function thread(over: Partial<StudentThread> = {}): StudentThread {
  return {
    id: "t-1",
    kind: "tutoring",
    status: "active",
    participants: [
      { userId: STUDENT, role: "student", invisible: false },
      { userId: TUTOR, role: "tutor", invisible: false },
    ],
    ...over,
  };
}

const asStudent: StudentViewer = { userId: STUDENT, role: "student" };
const asTutor: StudentViewer = { userId: TUTOR, role: "tutor" };
const asStranger: StudentViewer = { userId: "u-nobody", role: "student" };

function asParent(permitted: string[] = []): StudentViewer {
  return { userId: PARENT, role: "parent", permittedThreadIds: new Set(permitted) };
}

const withParent = (over: Partial<StudentThread> = {}): StudentThread =>
  thread({
    participants: [
      { userId: STUDENT, role: "student", invisible: false },
      { userId: TUTOR, role: "tutor", invisible: false },
      { userId: PARENT, role: "parent", invisible: false },
    ],
    ...over,
  });

/* --------------------------------------------------------- visibleThreads */

describe("visibleThreads", () => {
  it("shows a participant their own thread", () => {
    expect(visibleThreads([thread()], asStudent).map((t) => t.id)).toEqual(["t-1"]);
    expect(visibleThreads([thread()], asTutor).map((t) => t.id)).toEqual(["t-1"]);
  });

  it("shows a stranger nothing", () => {
    expect(visibleThreads([thread()], asStranger)).toEqual([]);
  });

  it("shows nothing for a role this build does not recognise, even with a seat", () => {
    // Deny by default. An old cookie carrying a renamed role must not fall
    // through to "see everything".
    const seated = thread({
      participants: [{ userId: "u-x", role: "student", invisible: false }],
    });
    expect(visibleThreads([seated], { userId: "u-x", role: "superuser" })).toEqual([]);
    expect(visibleThreads([seated], { userId: "u-x", role: "" })).toEqual([]);
    expect(visibleThreads([seated], { userId: "u-x", role: "staff" })).toEqual([]);
  });

  it("shows nothing to a viewer with no user id, even against a row with an empty userId", () => {
    const broken = thread({
      participants: [{ userId: "", role: "student", invisible: false }],
    });
    expect(visibleThreads([broken], { userId: "", role: "student" })).toEqual([]);
  });

  it("hides a thread from a removed participant", () => {
    const removed = thread({
      participants: [
        { userId: STUDENT, role: "student", invisible: false, leftAt: new Date("2026-01-01") },
        { userId: TUTOR, role: "tutor", invisible: false },
      ],
    });
    expect(visibleThreads([removed], asStudent)).toEqual([]);
    expect(visibleThreads([removed], asTutor)).toHaveLength(1);
  });

  it("hides a closed thread from its own participants", () => {
    // Thread.status: closed "hides the thread from the user".
    expect(visibleThreads([thread({ status: "closed" })], asStudent)).toEqual([]);
  });

  it("never lets an invisible seat read through the student side", () => {
    const observed = thread({
      participants: [{ userId: OPS, role: "student", invisible: true }],
    });
    expect(visibleThreads([observed], { userId: OPS, role: "student" })).toEqual([]);
  });

  it("shows a parent only the threads the student permitted", () => {
    const a = withParent({ id: "t-a" });
    const b = withParent({ id: "t-b" });

    expect(visibleThreads([a, b], asParent(["t-a"])).map((t) => t.id)).toEqual(["t-a"]);
  });

  it("shows a parent with no permission nothing at all", () => {
    expect(visibleThreads([withParent()], asParent())).toEqual([]);
    // Absent, not merely empty: a caller that forgot the field must not open
    // the gate.
    expect(visibleThreads([withParent()], { userId: PARENT, role: "parent" })).toEqual([]);
  });

  it("judges a parent by their seat even when the session claims to be the student", () => {
    // The escalation this exists to stop: one edited string in a session
    // should not turn a parent seat into a student seat.
    const claimed: StudentViewer = { userId: PARENT, role: "student" };
    expect(visibleThreads([withParent()], claimed)).toEqual([]);
  });

  it("does not let a permission substitute for a seat", () => {
    // A parent of a second child must not read the first child's thread just
    // because its id is in their permitted set.
    expect(visibleThreads([thread()], asParent(["t-1"]))).toEqual([]);
  });

  it("shows a student a broadcast they are a recipient of", () => {
    expect(visibleThreads([thread({ kind: "broadcast" })], asStudent)).toHaveLength(1);
  });

  it("returns [] for no threads and preserves the caller's order", () => {
    expect(visibleThreads([], asStudent)).toEqual([]);

    const ordered = [thread({ id: "t-3" }), thread({ id: "t-1" }), thread({ id: "t-2" })];
    expect(visibleThreads(ordered, asStudent).map((t) => t.id)).toEqual(["t-3", "t-1", "t-2"]);
  });
});

/* ------------------------------------------------------------ postRefusal */

describe("postRefusal", () => {
  it("lets a seated participant post into an active thread", () => {
    expect(postRefusal(thread(), asStudent)).toBeNull();
  });

  it("refuses a closed thread", () => {
    expect(postRefusal(thread({ status: "closed" }), asStudent)).toBe("thread-closed");
  });

  it("refuses a removed participant, and says they left rather than that they never were", () => {
    const removed = thread({
      participants: [
        { userId: STUDENT, role: "student", invisible: false, leftAt: new Date("2026-01-01") },
      ],
    });
    expect(postRefusal(removed, asStudent)).toBe("left-thread");
  });

  it("refuses a stranger", () => {
    expect(postRefusal(thread(), asStranger)).toBe("not-a-participant");
  });

  it("tells a stranger nothing about a closed thread's state", () => {
    // Answering "thread-closed" here would confirm that a guessed thread id
    // exists.
    expect(postRefusal(thread({ status: "closed" }), asStranger)).toBe("not-a-participant");
  });

  it("refuses an unrecognised role before it looks at the thread", () => {
    expect(postRefusal(thread(), { userId: STUDENT, role: "superuser" })).toBe("unknown-viewer");
    expect(postRefusal(thread(), { userId: "", role: "student" })).toBe("unknown-viewer");
  });

  it("refuses an invisible seat", () => {
    const observed = thread({
      participants: [{ userId: OPS, role: "student", invisible: true }],
    });
    expect(postRefusal(observed, { userId: OPS, role: "student" })).toBe("observer-cannot-send");
  });

  it("refuses a reply to a broadcast", () => {
    expect(postRefusal(thread({ kind: "broadcast" }), asStudent)).toBe("broadcast-is-one-way");
  });

  it("lets a permitted parent post and refuses one without permission", () => {
    expect(postRefusal(withParent(), asParent(["t-1"]))).toBeNull();
    expect(postRefusal(withParent(), asParent())).toBe("not-permitted");
  });

  it("has a message for every refusal it can return", () => {
    const refusals: StudentPostRefusal[] = [
      "not-a-participant",
      "thread-closed",
      "left-thread",
      "observer-cannot-send",
      "broadcast-is-one-way",
      "unknown-viewer",
      "not-permitted",
    ];
    for (const refusal of refusals) {
      expect(STUDENT_POST_REFUSAL_MESSAGES[refusal]).toBeTruthy();
    }
  });
});

describe("isStudentViewerRole", () => {
  it("accepts the three seats and rejects everything else", () => {
    expect(isStudentViewerRole("student")).toBe(true);
    expect(isStudentViewerRole("parent")).toBe(true);
    expect(isStudentViewerRole("tutor")).toBe(true);
    expect(isStudentViewerRole("staff")).toBe(false);
    expect(isStudentViewerRole("observer")).toBe(false);
    expect(isStudentViewerRole(undefined)).toBe(false);
    expect(isStudentViewerRole(null)).toBe(false);
  });
});

/* -------------------------------------------------------- supportThreadFor */

describe("supportThreadFor", () => {
  const support = (over: Partial<SupportThread> = {}): SupportThread => ({
    id: "s-1",
    kind: "support",
    status: "active",
    createdAt: new Date("2026-03-01T00:00:00Z"),
    participants: [{ userId: STUDENT, role: "student", invisible: false }],
    ...over,
  });

  it("finds the student's active support thread", () => {
    expect(supportThreadFor(STUDENT, [support()])?.id).toBe("s-1");
  });

  it("returns null when there is none, so the caller creates it lazily", () => {
    expect(supportThreadFor(STUDENT, [])).toBeNull();
  });

  it("ignores a tutoring thread the student is also in", () => {
    const tutoring: SupportThread = support({ id: "t-1", kind: "tutoring" });
    expect(supportThreadFor(STUDENT, [tutoring])).toBeNull();
  });

  it("returns null when every support thread is closed", () => {
    // A resolved thread stays resolved; reopening is operations' act.
    expect(supportThreadFor(STUDENT, [support({ status: "closed" })])).toBeNull();
  });

  it("ignores another student's support thread", () => {
    const theirs = support({
      participants: [{ userId: "u-other", role: "student", invisible: false }],
    });
    expect(supportThreadFor(STUDENT, [theirs])).toBeNull();
  });

  it("ignores a thread where the student has left, or is only an invisible seat", () => {
    const left = support({
      participants: [
        { userId: STUDENT, role: "student", invisible: false, leftAt: new Date("2026-04-01") },
      ],
    });
    const hidden = support({
      participants: [{ userId: STUDENT, role: "student", invisible: true }],
    });
    expect(supportThreadFor(STUDENT, [left])).toBeNull();
    expect(supportThreadFor(STUDENT, [hidden])).toBeNull();
  });

  it("ignores a seat held under another role", () => {
    const asParentSeat = support({
      participants: [{ userId: STUDENT, role: "parent", invisible: false }],
    });
    expect(supportThreadFor(STUDENT, [asParentSeat])).toBeNull();
  });

  it("picks the earliest of two active threads, whatever order they arrive in", () => {
    const older = support({ id: "s-old", createdAt: new Date("2026-01-01T00:00:00Z") });
    const newer = support({ id: "s-new", createdAt: new Date("2026-06-01T00:00:00Z") });

    expect(supportThreadFor(STUDENT, [newer, older])?.id).toBe("s-old");
    expect(supportThreadFor(STUDENT, [older, newer])?.id).toBe("s-old");
  });

  it("drops a row with an unparseable createdAt instead of letting it break the sort", () => {
    const broken = support({ id: "s-bad", createdAt: new Date("not a date") });
    const good = support({ id: "s-good", createdAt: new Date("2026-05-01T00:00:00Z") });

    expect(supportThreadFor(STUDENT, [broken, good])?.id).toBe("s-good");
    expect(supportThreadFor(STUDENT, [broken])).toBeNull();
  });

  it("returns null for an empty student id rather than matching an empty seat", () => {
    const broken = support({
      participants: [{ userId: "", role: "student", invisible: false }],
    });
    expect(supportThreadFor("", [broken])).toBeNull();
  });

  it("drafts a thread the lookup will then find", () => {
    const draft = supportThreadDraft(STUDENT);
    expect(draft.kind).toBe("support");
    expect(draft.status).toBe("active");
    expect(draft.participants).toEqual([{ userId: STUDENT, role: "student" }]);

    // The invariant that matters: what the draft creates is what the lookup
    // recognises. If either side drifts, this fails.
    const created: SupportThread = {
      ...draft,
      id: "s-created",
      createdAt: new Date("2026-07-01T00:00:00Z"),
      participants: [...draft.participants].map((p) => ({ ...p, invisible: false })),
    };
    expect(supportThreadFor(STUDENT, [created])?.id).toBe("s-created");
  });

  it("promises a window matching the operations SLA", () => {
    expect(SUPPORT_RESPONSE_WINDOW_HOURS).toBe(4);
  });
});

/* ---------------------------------------------------------- redactContact */

describe("redactContact", () => {
  it("flags a bare ten-digit number", () => {
    const text = "call me on 9876543210";
    expect(redactContact(text)).toEqual([
      { kind: "phone", start: 11, end: 21, text: "9876543210" },
    ]);
  });

  it("flags a number written with a country code and separators", () => {
    expect(redactContact("+91 98765 43210")[0]).toMatchObject({
      kind: "phone",
      text: "+91 98765 43210",
    });
    expect(redactContact("+1 (212) 555-0123")[0]?.kind).toBe("phone");
    expect(redactContact("my cell: 98765-43210")[0]?.text).toBe("98765-43210");
  });

  it("flags an email", () => {
    const flags = redactContact("reach me at ravi.k+ib@gmail.com please");
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ kind: "email", text: "ravi.k+ib@gmail.com" });
  });

  it("does not swallow the sentence's full stop", () => {
    expect(redactContact("mail ravi@x.co.")[0]?.text).toBe("ravi@x.co");
  });

  it("reports a phone-shaped email once, as an email", () => {
    const flags = redactContact("9876543210@gmail.com");
    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe("email");
  });

  it("returns both kinds sorted by start", () => {
    const flags = redactContact("9876543210 or ravi@x.co");
    expect(flags.map((f) => f.kind)).toEqual(["phone", "email"]);
    expect(flags[0]!.start).toBeLessThan(flags[1]!.start);
  });

  it("returns spans that are exactly the input's own characters", () => {
    // Guards the off-by-one that would make a renderer wrap the wrong range.
    const text = "+91 98765 43210 or ravi@x.co, and 9123456789";
    for (const flag of redactContact(text)) {
      expect(text.slice(flag.start, flag.end)).toBe(flag.text);
    }
  });

  it("leaves ordinary tutoring talk alone", () => {
    expect(redactContact("I scored 7 in HL Maths and 6 in SL Physics")).toEqual([]);
    expect(redactContact("the deadline is 2026-11-29")).toEqual([]);
    expect(redactContact("question 14, page 207")).toEqual([]);
    expect(redactContact("")).toEqual([]);
    expect(redactContact("   ")).toEqual([]);
  });

  it("needs ten digits, not nine", () => {
    expect(redactContact("987654321")).toEqual([]);
    expect(redactContact("9876543210")).toHaveLength(1);
  });

  it("stops at fifteen digits, the longest number E.164 allows", () => {
    expect(redactContact("123456789012345")).toHaveLength(1);
    expect(redactContact("1234567890123456")).toEqual([]);
  });

  it("does not flag part of an over-long digit run", () => {
    // A fifteen-digit prefix flagged out of a twenty-digit id would point the
    // reviewer at characters that mean nothing.
    expect(redactContact("order 12345678901234567890")).toEqual([]);
  });

  it("does not trip on a list of exam sessions", () => {
    expect(redactContact("2024 2025 2026")).toEqual([]);
    expect(redactContact("Paper 1 2024 2025 2026")).toEqual([]);
  });

  it("still flags a real number in the same message as a list of years", () => {
    const flags = redactContact("Paper 1 2024 2025 2026. Call 9876543210");
    expect(flags).toHaveLength(1);
    expect(flags[0]?.text).toBe("9876543210");
  });

  it("flags a grouped international number despite the year-list rule", () => {
    expect(redactContact("+44 20 7946 0958")).toHaveLength(1);
  });

  it("never rewrites: the flag carries the original text", () => {
    const text = "ring 9876543210";
    const flags = redactContact(text);
    expect(flags[0]?.text).toBe("9876543210");
    // The evidence a safety case needs is still readable in full.
    expect(text).toBe("ring 9876543210");
  });

  it("survives input that is not a string", () => {
    expect(redactContact(undefined as unknown as string)).toEqual([]);
    expect(redactContact(null as unknown as string)).toEqual([]);
    expect(redactContact(42 as unknown as string)).toEqual([]);
  });
});

describe("screensContact", () => {
  it("screens a tutoring thread and nothing else", () => {
    expect(screensContact({ kind: "tutoring", status: "active" })).toBe(true);
    // The student is meant to give operations a callback number.
    expect(screensContact({ kind: "support", status: "active" })).toBe(false);
    expect(screensContact({ kind: "team", status: "active" })).toBe(false);
    expect(screensContact({ kind: "broadcast", status: "active" })).toBe(false);
  });
});

/* ------------------------------------------------------------ parseReport */

describe("parseReport", () => {
  it("offers exactly the reasons the database CHECK accepts", () => {
    // A sixth reason here would be refused by Postgres with a raw error, on
    // the one form a frightened child might be filling in.
    expect([...REPORT_REASONS]).toEqual(["harassment", "inappropriate", "contact-sharing", "spam", "other"]);
    for (const reason of REPORT_REASONS) expect(REPORT_REASON_LABELS[reason]).toBeTruthy();
  });

  it("refuses a report with no reason, or one the list has never heard of", () => {
    expect(parseReport({ reason: undefined }).ok).toBe(false);
    expect(parseReport({ reason: "rude" }).ok).toBe(false);
    expect(parseReport({ reason: 3 }).ok).toBe(false);
  });

  it("refuses “something else” with nothing said about it", () => {
    // The CHECK refuses it too — this is the sentence instead of the error.
    expect(parseReport({ reason: "other" }).ok).toBe(false);
    expect(parseReport({ reason: "other", note: "   " }).ok).toBe(false);
    expect(parseReport({ reason: "other", note: "He keeps asking for my address" })).toEqual({
      ok: true,
      reason: "other",
      note: "He keeps asking for my address",
    });
  });

  it("stores a blank note as null, so “did they explain” has one spelling", () => {
    expect(parseReport({ reason: "spam", note: "  " })).toEqual({ ok: true, reason: "spam", note: null });
    expect(parseReport({ reason: "harassment" })).toEqual({ ok: true, reason: "harassment", note: null });
  });

  it("refuses a note longer than the queue is built to show", () => {
    expect(parseReport({ reason: "spam", note: "x".repeat(REPORT_NOTE_MAX + 1) }).ok).toBe(false);
    expect(parseReport({ reason: "spam", note: "x".repeat(REPORT_NOTE_MAX) }).ok).toBe(true);
  });
});

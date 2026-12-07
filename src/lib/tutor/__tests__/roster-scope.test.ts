import { describe, expect, it } from "vitest";

import {
  ROSTER_ACTIONS,
  allows,
  refusalReason,
  rosterFor,
  studentFor,
  type RosterAction,
  type RosterStudent,
} from "../roster-scope";

/**
 * The data-isolation rule for the whole tutor module.
 *
 * A tutor sees only their own students; a past student is visible but
 * read-only; parent contact appears only with consent. These are not three
 * nice-to-haves — the first is the rule that stops one tutor reading another's
 * roster, and it is tested here on the shape of what comes out, not just on the
 * filter, because a surface that can get at the raw row can bypass a filter.
 */

function student(overrides: Partial<RosterStudent> & { id: string }): RosterStudent {
  return {
    tutorId: "tutor-1",
    displayName: "Aarav Sharma",
    subject: "Physics HL",
    relationship: "active",
    lastSessionAt: new Date("2026-01-10T10:00:00.000Z"),
    ...overrides,
  };
}

const STUDENTS: RosterStudent[] = [
  student({ id: "mine-active", lastSessionAt: new Date("2026-01-10T10:00:00.000Z") }),
  student({
    id: "mine-older",
    displayName: "Bhavna Rao",
    lastSessionAt: new Date("2026-01-02T10:00:00.000Z"),
  }),
  student({
    id: "mine-past",
    displayName: "Chirag Nair",
    relationship: "past",
    lastSessionAt: new Date("2025-11-01T10:00:00.000Z"),
  }),
  student({ id: "theirs", tutorId: "tutor-2", displayName: "Priya Menon" }),
];

describe("a tutor sees only their own students", () => {
  it("leaves another tutor's student out of the roster entirely", () => {
    const ids = rosterFor("tutor-1", STUDENTS).map((entry) => entry.id);

    expect(ids).toEqual(["mine-active", "mine-older", "mine-past"]);
    expect(ids).not.toContain("theirs");
  });

  it("returns nothing for a tutor with no students", () => {
    expect(rosterFor("tutor-3", STUDENTS)).toEqual([]);
  });

  it("returns nothing for a blank viewer, rather than the whole table", () => {
    // An unauthenticated caller must not come out holding everybody because
    // two empty strings compared equal.
    expect(rosterFor("", STUDENTS)).toEqual([]);
    expect(rosterFor("   ", STUDENTS)).toEqual([]);
  });

  it("refuses a student id taken straight from the URL", () => {
    // The rule in one line: the id is a guess anybody can change, so it is
    // never the thing that selects the row.
    expect(studentFor("tutor-1", STUDENTS, "theirs")).toBeNull();
    expect(studentFor("tutor-1", STUDENTS, "does-not-exist")).toBeNull();
    expect(studentFor("tutor-1", STUDENTS, "")).toBeNull();

    expect(studentFor("tutor-1", STUDENTS, "mine-active")?.displayName).toBe("Aarav Sharma");
  });

  it("gives a not-yours and a not-found the same answer", () => {
    // Rendering "you are not allowed to see Priya Menon" would have leaked that
    // Priya Menon exists and who teaches her.
    expect(studentFor("tutor-1", STUDENTS, "theirs")).toBe(studentFor("tutor-1", STUDENTS, "nope"));
  });

  it("does not hand back the owning tutor id, so a surface cannot leak it", () => {
    const entry = studentFor("tutor-1", STUDENTS, "mine-active")!;
    expect(Object.keys(entry)).not.toContain("tutorId");
  });

  it("sorts active students first, most recently taught at the top", () => {
    expect(rosterFor("tutor-1", STUDENTS).map((e) => e.id)).toEqual([
      "mine-active",
      "mine-older",
      "mine-past",
    ]);
  });
});

describe("a past student is visible but read-only", () => {
  const past = () => studentFor("tutor-1", STUDENTS, "mine-past")!;
  const active = () => studentFor("tutor-1", STUDENTS, "mine-active")!;

  it("is still in the roster — the history is the tutor's own teaching record", () => {
    expect(past()).not.toBeNull();
    expect(past().status).toBe("past");
    expect(past().readOnly).toBe(true);
    expect(allows(past(), "view")).toBe(true);
  });

  it("refuses every write", () => {
    for (const action of ["add-note", "set-homework", "mark-attendance", "message"] as const) {
      expect(allows(past(), action)).toBe(false);
      expect(allows(active(), action)).toBe(true);
    }
  });

  it("says why, by name, for the disabled control", () => {
    expect(refusalReason(past(), "add-note")).toBe(
      "Chirag Nair is a past student. Their record is read-only.",
    );
    expect(refusalReason(active(), "add-note")).toBeNull();
  });

  it("treats an unrecognised relationship as past", () => {
    // The safe direction. A status this module has not been taught about —
    // "paused", "disputed", a typo in a migration — must not quietly grant
    // write access.
    for (const relationship of ["paused", "", null, undefined, "ACTIVE_PENDING"]) {
      const entry = studentFor("tutor-1", [student({ id: "s", relationship })], "s")!;
      expect(entry.readOnly).toBe(true);
    }

    // Exactly "active", in any casing, is the one thing that is not past.
    expect(studentFor("tutor-1", [student({ id: "s", relationship: "Active" })], "s")!.readOnly).toBe(
      false,
    );
  });

  it("refuses an action it has never heard of", () => {
    expect(allows(active(), "delete-everything" as RosterAction)).toBe(false);
  });
});

describe("parent contact appears only with consent", () => {
  const withParent = (consent: unknown) =>
    studentFor(
      "tutor-1",
      [
        student({
          id: "s",
          parent: {
            name: "Meera Sharma",
            phone: "+91 98100 00000",
            consent: consent as boolean | null | undefined,
          },
        }),
      ],
      "s",
    )!;

  it("shows the details when the parent agreed", () => {
    const entry = withParent(true);

    expect(entry.parentContact).toEqual({
      name: "Meera Sharma",
      email: null,
      phone: "+91 98100 00000",
    });
    expect(entry.parentContactWithheld).toBeNull();
    expect(allows(entry, "view-parent-contact")).toBe(true);
  });

  it.each([[false], [null], [undefined], ["true"], [1], [{}]])(
    "withholds them when consent is %p",
    (consent) => {
      // `true`, not truthy. A consent flag arriving as the string "false" from
      // a form or a Json column is how a strict rule becomes a permissive one.
      const entry = withParent(consent);

      expect(entry.parentContact).toBeNull();
      expect(entry.parentContactWithheld).toBe(
        "The parent has not agreed to share their contact details.",
      );
      expect(allows(entry, "view-parent-contact")).toBe(false);
      expect(refusalReason(entry, "view-parent-contact")).toContain("has not agreed");
    },
  );

  it("says so when there is no parent at all", () => {
    const entry = studentFor("tutor-1", [student({ id: "s" })], "s")!;
    expect(entry.parentContact).toBeNull();
    expect(entry.parentContactWithheld).toBe("No parent is on this student's record.");
  });

  it("does not show an empty contact card when consent was given but nothing was left", () => {
    const entry = studentFor(
      "tutor-1",
      [student({ id: "s", parent: { consent: true, name: "  ", email: null } })],
      "s",
    )!;

    expect(entry.parentContact).toBeNull();
    expect(entry.parentContactWithheld).toContain("has not left any details");
  });

  it("keeps consent independent of the relationship ending", () => {
    const entry = studentFor(
      "tutor-1",
      [student({ id: "s", relationship: "past", parent: { consent: true, phone: "+91 1" } })],
      "s",
    )!;

    // A past student's record is read-only; reading the parent's number is not
    // a write, and the consent that was given has not been withdrawn.
    expect(entry.readOnly).toBe(true);
    expect(allows(entry, "view-parent-contact")).toBe(true);
  });
});

describe("the action list", () => {
  it("has a decision for every action it declares", () => {
    const entry = studentFor("tutor-1", STUDENTS, "mine-active")!;
    for (const action of ROSTER_ACTIONS) {
      expect(typeof allows(entry, action)).toBe("boolean");
    }
  });
});

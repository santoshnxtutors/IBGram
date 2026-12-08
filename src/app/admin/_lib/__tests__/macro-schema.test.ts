import { describe, expect, it } from "vitest";

import {
  MAX_MACRO_ACTIONS,
  MAX_NOTE_LENGTH,
  MacroError,
  type MacroAction,
  describeMacro,
  macroToData,
  noteFieldFor,
  parseMacroActions,
  parseMacroScope,
  safeParseMacroActions,
  writableFieldsFor,
} from "../macro-schema";
import { getSurface } from "../surfaces";

const leads = getSurface("leads")!;
const tutors = getSurface("tutors")!;

/**
 * A macro's actions live in a Json column, so what comes back out of the
 * database is untrusted input even though a human typed it in once. These
 * specs are mostly about what a macro must NOT be able to do: write a field
 * the surface never published, set an enum to a value that is not an option,
 * or grow without bound.
 */

describe("writable fields", () => {
  it("are narrower than the filterable fields", () => {
    const writable = writableFieldsFor(leads);
    expect(writable).toContain("status");
    // A lead's email is filterable but must never be rewritable by a macro —
    // a bulk macro that overwrote contact details would be unrecoverable.
    expect(writable).not.toContain("email");
    expect(writable).not.toContain("phone");
    expect(writable).not.toContain("name");
  });

  it("are empty for a surface with no writable list", () => {
    expect(writableFieldsFor({ ...leads, key: "unlisted" })).toEqual([]);
  });

  it("names the notes column only where one exists", () => {
    expect(noteFieldFor(leads)).toBe("adminNotes");
    expect(noteFieldFor({ ...leads, key: "people" })).toBeNull();
  });
});

describe("parseMacroActions", () => {
  it("accepts a valid set-field action", () => {
    expect(parseMacroActions([{ type: "setField", field: "status", value: "contacted" }], leads)).toEqual([
      { type: "setField", field: "status", value: "contacted" },
    ]);
  });

  it("accepts a note and trims it", () => {
    expect(parseMacroActions([{ type: "addNote", text: "  called back  " }], leads)).toEqual([
      { type: "addNote", text: "called back" },
    ]);
  });

  it("refuses a field the surface does not allow a macro to write", () => {
    for (const field of ["email", "phone", "name", "ipAddress", "id", "__proto__"]) {
      expect(() =>
        parseMacroActions([{ type: "setField", field, value: "x" }], leads),
      ).toThrow(MacroError);
    }
  });

  it("refuses an enum value that is not a declared option", () => {
    expect(() =>
      parseMacroActions([{ type: "setField", field: "status", value: "deleted" }], leads),
    ).toThrow(/not a valid/i);
  });

  it("refuses a non-boolean for a boolean field", () => {
    expect(() =>
      parseMacroActions([{ type: "setField", field: "verified", value: "yes" }], tutors),
    ).toThrow(/true or false/i);
    expect(parseMacroActions([{ type: "setField", field: "verified", value: "true" }], tutors)).toEqual([
      { type: "setField", field: "verified", value: "true" },
    ]);
  });

  it("refuses an empty macro, a non-array, and an over-long one", () => {
    expect(() => parseMacroActions([], leads)).toThrow(/at least one/i);
    expect(() => parseMacroActions("nope", leads)).toThrow(MacroError);
    expect(() => parseMacroActions(null, leads)).toThrow(MacroError);
    const tooMany = Array.from({ length: MAX_MACRO_ACTIONS + 1 }, () => ({
      type: "setField",
      field: "status",
      value: "new",
    }));
    expect(() => parseMacroActions(tooMany, leads)).toThrow(/at most/i);
  });

  it("refuses an over-long note and an empty one", () => {
    expect(() => parseMacroActions([{ type: "addNote", text: "" }], leads)).toThrow(/some text/i);
    expect(() =>
      parseMacroActions([{ type: "addNote", text: "x".repeat(MAX_NOTE_LENGTH + 1) }], leads),
    ).toThrow(/limited to/i);
  });

  it("refuses a note on a surface with no notes column", () => {
    const people = getSurface("people")!;
    expect(() => parseMacroActions([{ type: "addNote", text: "hi" }], people)).toThrow(
      /no notes column/i,
    );
  });

  it("refuses an unknown action type", () => {
    expect(() => parseMacroActions([{ type: "deleteRow" }], leads)).toThrow(/unknown action/i);
    expect(() => parseMacroActions([{ type: "sendEmail", to: "x" }], leads)).toThrow(/unknown action/i);
  });
});

describe("safeParseMacroActions", () => {
  it("keeps the good actions and drops the stale one", () => {
    // The row was written when `email` was writable; it no longer is. The
    // macro should still fire its valid half rather than vanish from the menu.
    const stored = [
      { type: "setField", field: "status", value: "closed" },
      { type: "setField", field: "email", value: "x@y.z" },
      { type: "addNote", text: "closed as spam" },
    ];
    expect(safeParseMacroActions(stored, leads)).toEqual([
      { type: "setField", field: "status", value: "closed" },
      { type: "addNote", text: "closed as spam" },
    ]);
  });

  it("returns an empty list for junk rather than throwing", () => {
    expect(safeParseMacroActions(null, leads)).toEqual([]);
    expect(safeParseMacroActions({ not: "an array" }, leads)).toEqual([]);
    expect(safeParseMacroActions([1, "two", null], leads)).toEqual([]);
  });
});

describe("macroToData", () => {
  const actions: MacroAction[] = [
    { type: "setField", field: "status", value: "contacted" },
    { type: "addNote", text: "rang, left voicemail" },
  ];

  it("builds the Prisma data for one row", () => {
    const data = macroToData(actions, leads, null, "[9 Nov]");
    expect(data.status).toBe("contacted");
    expect(data.adminNotes).toBe("[9 Nov] rang, left voicemail");
  });

  it("appends to an existing note instead of replacing it", () => {
    const data = macroToData(actions, leads, "earlier note", "[9 Nov]");
    expect(data.adminNotes).toBe("earlier note\n[9 Nov] rang, left voicemail");
  });

  it("coerces a boolean field rather than writing the string \"true\"", () => {
    const data = macroToData(
      [{ type: "setField", field: "verified", value: "true" }],
      tutors,
      null,
      "[9 Nov]",
    );
    expect(data.verified).toBe(true);
    expect(data.verified).not.toBe("true");
  });

  it("writes nothing for a surface with no notes column", () => {
    const people = getSurface("people")!;
    const data = macroToData([{ type: "addNote", text: "hi" }], people, null, "[9 Nov]");
    expect(Object.keys(data)).toEqual([]);
  });
});

describe("describeMacro", () => {
  it("reads as a sentence per action, using the field's label", () => {
    expect(
      describeMacro(
        [
          { type: "setField", field: "status", value: "contacted" },
          { type: "addNote", text: "rang back" },
        ],
        leads,
      ),
    ).toEqual(['Set Status to Contacted', 'Add a note: "rang back"']);
  });

  it("truncates a long note", () => {
    const [line] = describeMacro([{ type: "addNote", text: "x".repeat(200) }], leads);
    expect(line!.length).toBeLessThan(90);
    expect(line).toContain("…");
  });
});

describe("email, job and assign-to-me actions", () => {
  it("accepts each where the surface supports it", () => {
    expect(
      parseMacroActions(
        [
          { type: "email", templateKey: " lead.followup " },
          { type: "createJob", jobType: "call", title: "  Call back  ", dueInMinutes: "60" },
          { type: "assignToMe" },
        ],
        leads,
      ),
    ).toEqual([
      { type: "email", templateKey: "lead.followup" },
      { type: "createJob", jobType: "call", title: "Call back", dueInMinutes: 60 },
      { type: "assignToMe" },
    ]);
    // No due time is a job with no deadline, not a refusal.
    expect(parseMacroActions([{ type: "createJob", jobType: "followup", title: "Chase", dueInMinutes: "" }], tutors)).toEqual([
      { type: "createJob", jobType: "followup", title: "Chase" },
    ]);
  });

  it("refuses a job of an unknown kind, with no title, or due outside 1 minute to 30 days", () => {
    expect(() => parseMacroActions([{ type: "createJob", jobType: "lunch", title: "x" }], leads)).toThrow(/kind of work/);
    expect(() => parseMacroActions([{ type: "createJob", jobType: "call", title: "  " }], leads)).toThrow(/needs a title/);
    for (const due of [0, -5, 1.5, 30 * 24 * 60 + 1, "soon"]) {
      expect(() => parseMacroActions([{ type: "createJob", jobType: "call", title: "x", dueInMinutes: due }], leads)).toThrow(
        /between 1 minute and 30 days/,
      );
    }
  });

  it("refuses assign-to-me where the record has no owner, and an email with no template", () => {
    expect(() => parseMacroActions([{ type: "assignToMe" }], tutors)).toThrow(/no owner/);
    expect(() => parseMacroActions([{ type: "email", templateKey: "" }], leads)).toThrow(/choose an email template/);
    expect(() => parseMacroActions([{ type: "email", templateKey: "x" }], getSurface("people")!)).toThrow(/no email address/);
  });

  it("writes no field for them, and describes each in words", () => {
    const actions = parseMacroActions(
      [
        { type: "email", templateKey: "lead.followup" },
        { type: "createJob", jobType: "call", title: "Call back", dueInMinutes: 120 },
        { type: "assignToMe" },
      ],
      leads,
    );
    expect(macroToData(actions, leads, null, "[9 Nov]")).toEqual({});
    expect(describeMacro(actions, leads)).toEqual([
      `Email "lead.followup" to the record's address`,
      'Raise a call job: "Call back", due in 2 hours',
      "Assign to whoever runs it",
    ]);
  });
});

describe("parseMacroScope", () => {
  it("is no limit when both halves are blank", () => {
    expect(parseMacroScope(leads, "", "")).toBeNull();
    expect(parseMacroScope(leads, null, undefined)).toBeNull();
  });

  it("takes a kind the surface can be filtered by, and the place as a slug", () => {
    expect(parseMacroScope(leads, "city", " Gurgaon ")).toEqual({ scopeKind: "city", scopeRef: "gurgaon" });
    expect(parseMacroScope(tutors, "state", "haryana")).toEqual({ scopeKind: "state", scopeRef: "haryana" });
  });

  it("refuses a kind that would match no row, half a scope, and a place that is not a slug", () => {
    // Leads carry only the page they came from, so a state limit would match nothing.
    expect(() => parseMacroScope(leads, "state", "haryana")).toThrow(MacroError);
    expect(() => parseMacroScope(leads, "team", "abc")).toThrow(/city, area/);
    expect(() => parseMacroScope(leads, "city", "")).toThrow(/slug/);
    expect(() => parseMacroScope(leads, "", "gurgaon")).toThrow(MacroError);
    expect(() => parseMacroScope(leads, "city", "new delhi")).toThrow(/slug/);
  });
});

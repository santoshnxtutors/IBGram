import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ATTENDANCE_LABELS } from "@/lib/sessions/attendance";

import {
  RECAP_EMPTY,
  RECAP_HEADINGS,
  RECAP_NOT_MARKED,
  RECAP_SECTION_ORDER,
  buildRecap,
  type RecapInput,
} from "../recap";

/**
 * The recap, and the two promises it makes.
 *
 * **One: there is no model.** §5.7.9 decided the recap is *assembled*, not
 * generated, so it can never describe a lesson that did not happen. The test
 * for that is traceability — every line the recap emits is either a constant
 * from the fixed template or a value handed in. If a sentence ever appears
 * that is neither, something started writing prose about a child's education
 * from nothing, and that is the failure this file exists to catch.
 *
 * **Two: the private note is not in it.** `LessonNote.privateNote` is its own
 * column so a family-facing body can be BUILT from named fields rather than
 * FILTERED of a spread. `RecapInput` has no such field, the loader does not
 * select the column, and the draft autosave has no parameter for it. All three
 * are asserted below, including against the source, because a type is not a
 * runtime guarantee and this leak is unrecallable.
 */

const INPUT: RecapInput = {
  studentName: "Aarav Mehta",
  subject: "Physics HL",
  date: "2026-11-12",
  topicsCovered: "Projectile motion\nResolving components",
  homework: "Paper 1 Q4 and Q5",
  homeworkDue: "2026-11-19",
  boardPages: [
    { label: "Page 1", syllabusPoint: "2.1 Motion" },
    { label: "Page 2", syllabusPoint: null },
  ],
  doubts: [{ text: "Why does the horizontal velocity not change?" }],
  attendance: [
    { name: "Aarav Mehta", status: "present" },
    { name: "Priya Nair", status: "late" },
  ],
};

const EMPTY: RecapInput = {
  studentName: "Aarav Mehta",
  subject: "Physics HL",
  date: "2026-11-12",
  topicsCovered: null,
  homework: null,
  homeworkDue: null,
  boardPages: [],
  doubts: [],
  attendance: [],
};

/** Every value the recap was given, longest first so replacement is greedy. */
function inputValues(input: RecapInput): string[] {
  return [
    input.studentName,
    input.subject,
    input.date,
    ...(input.topicsCovered ?? "").split("\n"),
    ...(input.homework ?? "").split("\n"),
    input.homeworkDue ?? "",
    ...input.boardPages.flatMap((page) => [page.label, page.syllabusPoint ?? ""]),
    ...input.doubts.map((doubt) => doubt.text),
    ...input.attendance.flatMap((person) => [
      person.name,
      person.status ? ATTENDANCE_LABELS[person.status] : RECAP_NOT_MARKED,
    ]),
  ]
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
}

/**
 * The only words the template adds to a value it was given.
 *
 * Declared here on purpose: a new word in the recap has to be added to this
 * list by the person adding it, which is the moment to ask whether it is a
 * fact or a flourish.
 */
const GLUE = ["Due:", RECAP_NOT_MARKED];

describe("the recap contains nothing that is not traceable to an input row", () => {
  it("emits only template constants and values it was handed", () => {
    const recap = buildRecap(INPUT);
    const values = inputValues(INPUT);
    const emptySentences = new Set(Object.values(RECAP_EMPTY));
    const headings = new Set<string>(Object.values(RECAP_HEADINGS));

    for (const line of recap.body.split("\n")) {
      if (line === "" || line === recap.headline || headings.has(line)) continue;

      expect(line.startsWith("- "), `"${line}" is neither a heading nor a row`).toBe(true);
      const bare = line.slice(2);
      if (emptySentences.has(bare)) continue;

      // Strip every value the recap was given, then every declared glue word.
      // Whatever is left is a sentence nobody supplied — which is exactly what
      // a model would have produced, and the thing §5.7.9 forbids.
      let residue = bare;
      for (const value of values) residue = residue.split(value).join("");
      for (const word of GLUE) residue = residue.split(word).join("");

      expect(residue.replace(/[\s—·:,.-]/g, ""), `"${bare}" is not traceable to an input row`).toBe(
        "",
      );
    }
  });

  it("puts every input row into the body somewhere", () => {
    // The other half of traceability: nothing invented, and nothing dropped.
    const recap = buildRecap(INPUT);
    for (const value of inputValues(INPUT)) {
      expect(recap.body, `"${value}" was handed in and never rendered`).toContain(value);
    }
  });

  it("is the same every time, because nothing generates it", () => {
    expect(buildRecap(INPUT).body).toBe(buildRecap(INPUT).body);
  });

  it("ignores any property the module has not declared", () => {
    /**
     * A caller that widens the object — a loader selecting one column too
     * many, say — must not have that reach the body. The recap reads named
     * fields; it does not spread what it was passed.
     */
    const smuggled = {
      ...INPUT,
      privateNote: "Struggling badly, parents are in denial about it",
      notes: "anything else nobody declared",
    } as RecapInput;

    const body = buildRecap(smuggled).body;
    expect(body).not.toContain("denial");
    expect(body).not.toContain("anything else");
  });
});

describe("a section with no rows says so, rather than inventing filler", () => {
  it("names every section even when the lesson recorded nothing", () => {
    const recap = buildRecap(EMPTY);

    expect(recap.sections.map((section) => section.key)).toEqual([...RECAP_SECTION_ORDER]);
    for (const section of recap.sections) {
      expect(section.empty).toBe(true);
      expect(section.lines).toEqual([RECAP_EMPTY[section.key]]);
    }
  });

  it("says no homework was set", () => {
    expect(buildRecap(EMPTY).body).toContain("No homework was set.");
  });

  it("says attendance is not marked rather than guessing it", () => {
    const body = buildRecap(EMPTY).body;
    expect(body).toContain("Attendance has not been marked yet.");
    for (const label of Object.values(ATTENDANCE_LABELS)) {
      expect(body).not.toContain(label);
    }
  });

  it("never shows a due date with no homework to be due", () => {
    const body = buildRecap({ ...EMPTY, homeworkDue: "2026-11-19" }).body;
    expect(body).not.toContain("2026-11-19");
    expect(body).toContain("No homework was set.");
  });

  it("keeps the fixed order whatever the lesson held", () => {
    expect(buildRecap(INPUT).sections.map((section) => section.key)).toEqual([
      ...RECAP_SECTION_ORDER,
    ]);
  });

  it("marks a person with no mark as not marked, not as absent", () => {
    const body = buildRecap({
      ...EMPTY,
      attendance: [{ name: "Aarav Mehta", status: null }],
    }).body;
    expect(body).toContain(`Aarav Mehta: ${RECAP_NOT_MARKED}`);
    expect(body).not.toContain("Absent");
  });
});

/* -------------------------------------------------------------------------- */
/* The private note                                                           */
/* -------------------------------------------------------------------------- */

function source(file: string): string {
  return readFileSync(path.join(process.cwd(), file), "utf8");
}

/** Comments mention `privateNote` by name; the checks below read code only. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("the private note never reaches the family or the event stream", () => {
  it("has no place on the recap's input type", () => {
    expect(code(source("src/lib/studio/recap.ts"))).not.toContain("privateNote");
  });

  it("is not selected by the query that builds the recap", () => {
    const text = code(source("src/app/(dashboard)/studio/[sessionId]/note-actions.ts"));
    // The recap loader's own select, isolated from the note loader's.
    const loader = text.slice(text.indexOf("export async function loadRecapAction"));
    expect(loader).not.toContain("privateNote");
  });

  it("has no parameter on the draft autosave, so there is nothing to leave out", () => {
    const text = code(source("src/app/(dashboard)/studio/[sessionId]/note-actions.ts"));
    const start = text.indexOf("export async function saveNoteDraftAction");
    const draft = text.slice(start, text.indexOf("export async function", start + 1));

    expect(start).toBeGreaterThan(-1);
    expect(draft).not.toContain("privateNote");
    expect(draft).toContain("note.draft");
  });

  it("never crosses the data channel", () => {
    /**
     * Every other surface in this room publishes to a LiveKit topic. A packet
     * reaches every browser in the room, including the student's, so the note
     * must not be sent at all — not filtered on the way out, not sent to one
     * identity. The absence of `publishData` from this component is the whole
     * guarantee.
     */
    const note = code(source("src/app/(dashboard)/studio/[sessionId]/InRoomNote.tsx"));
    expect(note).not.toContain("publishData");
    expect(note).not.toContain("RoomEvent");
  });

  it("is not in the note.saved evidence row either", () => {
    const text = code(source("src/app/(dashboard)/studio/[sessionId]/note-actions.ts"));
    const start = text.indexOf('kind: "note.saved"');
    expect(start).toBeGreaterThan(-1);
    const payload = text.slice(start, start + 400);
    // A boolean saying one exists is evidence; the text itself would be a leak
    // into an append-only row nobody can delete.
    expect(payload).toContain("hasPrivateNote");
    expect(payload).not.toContain("privateNote:");
  });
});

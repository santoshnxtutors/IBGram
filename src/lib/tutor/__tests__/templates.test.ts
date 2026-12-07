import { describe, expect, it } from "vitest";

import {
  type LessonTemplate,
  MAX_TEMPLATE_BODY,
  applyTemplate,
  durationWarning,
  forSubject,
  orderTemplates,
  validateTemplate,
} from "../templates";

/**
 * Lesson plan templates — teacherplan.md §7 Phase T3.
 *
 * The first describe block is the one that matters. The rest is ordering and
 * validation, which are cheap to get right and cheap to break.
 */

const template = (over: Partial<LessonTemplate> = {}): LessonTemplate => ({
  id: "t1",
  name: "Projectiles intro",
  subject: "Physics HL",
  topics: "Horizontal launch, components of velocity at impact.",
  homework: "Worksheet Q4-Q9.",
  notes: "They always resolve the vectors the wrong way round. Do not let them use a calculator for part a.",
  durationMinutes: 60,
  usageCount: 3,
  lastUsedAt: new Date("2026-11-01T10:00:00Z"),
  ...over,
});

describe("the tutor's private plan notes never reach the student", () => {
  /**
   * `LessonTemplate.notes` is the tutor's coaching note about the plan.
   * `LessonNote.topicsCovered` and `LessonNote.homework` are BOTH read by the
   * parent report. If applying a template carried the notes across, a tutor's
   * candid assessment — "they always get this wrong" — would land in front of
   * a family, for every lesson taught from that plan, silently and forever.
   */
  it("does not copy the plan's private notes into either student-visible field", () => {
    const source = template();
    const applied = applyTemplate(source);

    expect(applied.topics).not.toContain("wrong way round");
    expect(applied.homework).not.toContain("wrong way round");
    expect(JSON.stringify(applied)).not.toContain("calculator");
  });

  it("returns ONLY the two student-visible fields", () => {
    // Omission by construction, not by `delete`. A column added to
    // LessonTemplate later must not be able to ride along in a spread — which
    // is exactly how the `{...template}` + `delete` version of this leaks.
    const applied = applyTemplate(template());
    expect(Object.keys(applied).sort()).toEqual(["homework", "topics"]);
  });

  it("still omits them when the template is passed with extra columns on it", () => {
    const withExtras = {
      ...template(),
      privateRate: "₹4000",
      internalFlag: "do not share",
    } as unknown as LessonTemplate;

    const applied = applyTemplate(withExtras);
    expect(JSON.stringify(applied)).not.toContain("4000");
    expect(JSON.stringify(applied)).not.toContain("do not share");
  });
});

describe("applying a template to a note already being written", () => {
  it("appends rather than replacing, so typed work is not discarded", () => {
    const applied = applyTemplate(template(), {
      topics: "Started with a recap of last week.",
      homework: "",
    });

    expect(applied.topics).toContain("Started with a recap");
    expect(applied.topics).toContain("Horizontal launch");
  });

  it("does not duplicate itself when applied twice", () => {
    // A double-click on the Apply button is the ordinary case, not an edge one.
    const once = applyTemplate(template());
    const twice = applyTemplate(template(), once);

    expect(twice.topics).toBe(once.topics);
    expect(twice.homework).toBe(once.homework);
  });

  it("handles a template with no homework without writing 'null' into the note", () => {
    const applied = applyTemplate(template({ homework: null }), { homework: "Finish the past paper." });
    expect(applied.homework).toBe("Finish the past paper.");

    const empty = applyTemplate(template({ homework: null }));
    expect(empty.homework).toBe("");
  });
});

describe("whether the plan fits the class", () => {
  it("warns when the plan is too long for the slot", () => {
    expect(durationWarning(template({ durationMinutes: 90 }), 60)).toMatch(/not get through all of it/i);
  });

  it("warns when the plan is far shorter than the slot", () => {
    expect(durationWarning(template({ durationMinutes: 30 }), 90)).toMatch(/time left over/i);
  });

  it("stays quiet within ten minutes, because that is the same lesson", () => {
    expect(durationWarning(template({ durationMinutes: 60 }), 55)).toBeNull();
    expect(durationWarning(template({ durationMinutes: 60 }), 60)).toBeNull();
  });

  it("stays quiet when either side is unknown", () => {
    // Warning on "we do not know" is how people learn to ignore warnings.
    expect(durationWarning(template({ durationMinutes: null }), 60)).toBeNull();
    expect(durationWarning(template(), null)).toBeNull();
  });
});

describe("the order the picker shows", () => {
  it("puts recently used first, then most used", () => {
    const old = template({ id: "old", name: "A", lastUsedAt: new Date("2026-01-01"), usageCount: 99 });
    const recent = template({ id: "recent", name: "Z", lastUsedAt: new Date("2026-11-10"), usageCount: 1 });

    expect(orderTemplates([old, recent]).map((t) => t.id)).toEqual(["recent", "old"]);
  });

  it("puts a never-used plan after a used one", () => {
    const never = template({ id: "never", lastUsedAt: null, usageCount: 0 });
    const used = template({ id: "used", lastUsedAt: new Date("2026-02-01"), usageCount: 1 });

    expect(orderTemplates([never, used]).map((t) => t.id)).toEqual(["used", "never"]);
  });

  it("is stable when two plans tie, so the list does not reshuffle under the pointer", () => {
    const a = template({ id: "a", name: "Alpha", lastUsedAt: null, usageCount: 0 });
    const b = template({ id: "b", name: "Beta", lastUsedAt: null, usageCount: 0 });

    expect(orderTemplates([b, a]).map((t) => t.id)).toEqual(["a", "b"]);
    expect(orderTemplates([a, b]).map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("filtering by subject", () => {
  it("sorts the matching subject first but keeps everything reachable", () => {
    const physics = template({ id: "p", subject: "Physics HL", lastUsedAt: null, usageCount: 0 });
    const maths = template({ id: "m", subject: "Maths AA HL", lastUsedAt: new Date("2026-11-12"), usageCount: 9 });

    const ordered = forSubject([maths, physics], "Physics HL");

    // Physics first despite Maths being used more recently and more often...
    expect(ordered[0]!.id).toBe("p");
    // ...but Maths is still in the list. Hiding it would look broken to a
    // tutor who legitimately wants a plan filed elsewhere.
    expect(ordered.map((t) => t.id)).toContain("m");
  });

  it("ignores case and surrounding space in the subject", () => {
    const t = template({ subject: "  physics hl  " });
    expect(forSubject([t], "Physics HL")[0]!.id).toBe(t.id);
  });

  it("returns the normal order when no subject is given", () => {
    const list = [template({ id: "a" }), template({ id: "b", lastUsedAt: new Date("2026-11-13") })];
    expect(forSubject(list, null).map((t) => t.id)).toEqual(["b", "a"]);
  });
});

describe("validation, in words a tutor can act on", () => {
  it("accepts a complete plan", () => {
    expect(validateTemplate(template())).toEqual([]);
  });

  it("names the field and says what would be right", () => {
    const problems = validateTemplate({ name: "", topics: "" });
    // "Required" tells somebody they are wrong without telling them what is right.
    expect(problems.join(" ")).toMatch(/name you will recognise/i);
    expect(problems.join(" ")).toMatch(/what the lesson covers/i);
  });

  it("refuses a body past the ceiling", () => {
    const problems = validateTemplate(template({ topics: "x".repeat(MAX_TEMPLATE_BODY + 1) }));
    expect(problems.join(" ")).toMatch(/keep it under/i);
  });

  it("refuses a nonsense duration but allows it to be absent", () => {
    expect(validateTemplate(template({ durationMinutes: 0 })).join(" ")).toMatch(/between 5 and 480/);
    expect(validateTemplate(template({ durationMinutes: 1000 })).join(" ")).toMatch(/between 5 and 480/);
    expect(validateTemplate(template({ durationMinutes: 45.5 })).join(" ")).toMatch(/whole number/);
    expect(validateTemplate(template({ durationMinutes: null }))).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";

import { draftOf, parseDraft } from "../draft";
import { MOVES, editRule, moveError, movesFor, type Move } from "../review";
import type { Question } from "../types";
import { questionErrors } from "../validate";

/**
 * The question pipeline's rules (RESOURCESADMINPLAN.md §4.6): only a clean
 * question is marked checked, a second person approves, sending back or
 * unpublishing needs a reason, and editing a reviewed question needs publish
 * rights and sends it back to draft. These decide what reaches students.
 */

const editor = new Set(["content.edit"]);
const reviewer = new Set(["content.edit", "content.publish"]);

const base = { capabilities: reviewer, actorId: "u_reviewer", checkedBy: "u_author", computerErrors: [], note: "" };

describe("moveError", () => {
  it("allows each move only from its own stages", () => {
    expect(moveError("check", { ...base, status: "draft" })).toBeNull();
    expect(moveError("check", { ...base, status: "approved" })).toMatch(/./);
    expect(moveError("publish", { ...base, status: "checked" })).toMatch(/./);
    expect(moveError("publish", { ...base, status: "approved" })).toBeNull();
  });

  it("refuses to mark checked while the computer check fails", () => {
    expect(moveError("check", { ...base, status: "draft", computerErrors: ["part (a) has no answer"] })).toMatch(/computer|check/i);
  });

  it("needs a second person to approve", () => {
    expect(moveError("approve", { ...base, status: "checked", checkedBy: "u_reviewer" })).toMatch(/second person/i);
    expect(moveError("approve", { ...base, status: "checked", checkedBy: "u_author" })).toBeNull();
  });

  it("needs publish rights to approve, send back, publish or unpublish", () => {
    for (const move of ["approve", "sendBack", "publish", "unpublish"] as Move[]) {
      const status = MOVES[move].from[0];
      expect(moveError(move, { ...base, capabilities: editor, status, note: "a long enough reason" })).toMatch(/./);
    }
    expect(moveError("check", { ...base, capabilities: editor, status: "draft" })).toBeNull();
  });

  it("needs a reason to send back or unpublish", () => {
    expect(moveError("sendBack", { ...base, status: "checked", note: "no" })).toMatch(/reason|note|characters/i);
    expect(moveError("sendBack", { ...base, status: "checked", note: "Part (b) answer is wrong" })).toBeNull();
    expect(moveError("unpublish", { ...base, status: "published", note: "  short " })).toMatch(/./);
  });
});

describe("movesFor and editRule", () => {
  it("offers an editor only Mark checked", () => {
    expect(movesFor("draft", editor)).toEqual(["check"]);
    expect(movesFor("checked", editor)).toEqual([]);
    expect(movesFor("checked", reviewer).sort()).toEqual(["approve", "sendBack"]);
  });

  it("sends a reviewed question back to draft when edited, but keeps a live one live", () => {
    expect(editRule("draft", editor)).toEqual({ error: null, after: "draft" });
    expect(editRule("checked", editor)).toEqual({ error: null, after: "draft" });
    expect(editRule("approved", editor).error).toMatch(/./);
    expect(editRule("approved", reviewer)).toEqual({ error: null, after: "draft" });
    expect(editRule("published", editor).error).toMatch(/./);
    expect(editRule("published", reviewer)).toEqual({ error: null, after: "published" });
  });
});

const question: Question = {
  id: "q1",
  code: "TST-01",
  mode: "paper",
  section: "Section A",
  rung: null,
  angle: null,
  skill: "Quadratics",
  criteria: [],
  difficulty: 2,
  calculator: false,
  stem: "Solve $x^2 - 5x + 6 = 0$.",
  parts: [{ label: "a", text: "Find $x$.", marks: 2, kind: "num", answer: [2, 3], check: { zeros: "x^2-5x+6" }, scheme: ["M1 Factorises", "A1 Both roots"], solution: "$(x-2)(x-3)=0$" }],
  steps: null,
  position: 3,
};

describe("the editor's draft", () => {
  it("round-trips a question through the form unchanged", () => {
    const parsed = parseDraft(question, draftOf(question));
    expect(parsed).toEqual({ question });
  });

  it("says what is wrong instead of throwing on bad JSON or numbers", () => {
    expect(parseDraft(question, { ...draftOf(question), parts: "[{ label: a }" })).toEqual({ error: expect.stringMatching(/JSON/) });
    expect(parseDraft(question, { ...draftOf(question), parts: "{}" })).toEqual({ error: expect.stringMatching(/list/) });
    expect(parseDraft(question, { ...draftOf(question), rung: "two" })).toEqual({ error: expect.stringMatching(/Rung/) });
    expect(parseDraft(question, { ...draftOf(question), steps: '["a", 2]' })).toEqual({ error: expect.stringMatching(/strings/) });
  });

  it("reads criteria loosely and blanks as null", () => {
    const parsed = parseDraft(question, { ...draftOf(question), criteria: "a, b c", section: "  " });
    expect("question" in parsed && parsed.question.criteria).toEqual(["A", "B", "C"]);
    expect("question" in parsed && parsed.question.section).toBeNull();
  });
});

describe("questionErrors (the computer check)", () => {
  it("passes a complete question and counts its marks", () => {
    expect(questionErrors({ ...question })).toEqual({ errors: [], marks: 2 });
  });

  it("catches a part with no answer, no scheme or marks that do not add up", () => {
    const broken = { ...question, parts: [{ label: "a", text: "Find $x$.", marks: 2, kind: "num" as const, scheme: ["M1 Factorises"] }] };
    const { errors } = questionErrors(broken);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(" ")).toMatch(/TST-01/);
  });
});

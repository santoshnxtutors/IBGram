import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ reportMistakeAction: vi.fn() }));

const { QuestionCard } = await import("../QuestionCard");

/** "Something wrong with this question?" appears once a question is marked, never before. */

const q = {
  id: "q1",
  code: "TST-01",
  mode: "paper" as const,
  section: null,
  rung: null,
  angle: null,
  skill: null,
  criteria: [],
  difficulty: 2,
  calculator: false,
  position: 1,
  stem: "Solve.",
  stemHtml: "Solve.",
  tiles: null,
  marks: 2,
  parts: [{ label: "a", text: "Find x.", marks: 2, kind: "num" as const, html: "Find x.", optionsHtml: null }],
};
const result = { id: "q1", code: "TST-01", got: 2, max: 2, parts: [] };

describe("QuestionCard report link", () => {
  it("shows only after marking, and only where a slug is given", () => {
    const card = (props: Record<string, unknown>) => renderToString(<QuestionCard q={q as never} number={1} answers={{}} onAnswer={() => {}} {...props} />);
    expect(card({ reportSlug: "aa-sl" })).not.toContain("Something wrong");
    expect(card({ reportSlug: "aa-sl", result })).toContain("Something wrong with this question?");
    expect(card({ result })).not.toContain("Something wrong");
  });
});

describe("QuestionCard code", () => {
  it("never shows the internal question code to students, only where asked (admin preview)", () => {
    const card = (props: Record<string, unknown>) => renderToString(<QuestionCard q={q as never} number={1} answers={{}} onAnswer={() => {}} {...props} />);
    expect(card({})).not.toContain("TST-01");
    expect(card({ result })).not.toContain("TST-01");
    expect(card({ showCode: true })).toContain("TST-01");
  });
});

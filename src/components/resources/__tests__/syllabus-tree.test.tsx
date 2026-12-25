import { renderToString } from "react-dom/server";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { CourseTopics, TopicLine } from "@/lib/resources/topics-covered";

import { CourseGlance, SyllabusExplorer } from "../SyllabusTree";

/** The course page's tiles and syllabus explorer: numbered rows, tags, the tier toggle, nothing paid. */

const topic = (title: string, year: number | null, count: number, extra: Partial<TopicLine> = {}): TopicLine => ({ title, year, tag: null, count, added: 0, subtopics: [], ...extra });

const extended: CourseTopics = {
  slug: "myp-extended-maths-4-5",
  title: "MYP 4–5 Extended Mathematics",
  tag: "Extended",
  branches: [
    { title: "Number", count: 66, topics: [topic("Standard form", 4, 40), topic("Surds", 5, 26, { tag: "Extended", added: 26, subtopics: [{ title: "Simplifying surds", tag: null }] })] },
    {
      title: "Algebra",
      count: 1234,
      topics: [
        topic("Quadratics", 5, 1234, {
          added: 6,
          subtopics: [
            { title: "Factorising", tag: null },
            { title: "The discriminant", tag: "Extended" },
          ],
        }),
      ],
    },
  ],
  topics: 3,
  questions: 1300,
  mocks: 4,
  ladders: 3,
  sets: 0,
  paper3: 0,
};

const standard: CourseTopics = {
  ...extended,
  slug: "myp-standard-maths-4-5",
  title: "MYP 4–5 Standard Mathematics",
  tag: null,
  branches: [{ title: "Number", count: 40, topics: [topic("Standard form", 4, 40)] }],
  topics: 1,
  questions: 40,
};

describe("CourseGlance", () => {
  it("shows real counts in tabular figures and hides a 0 tile", () => {
    const html = renderToString(<CourseGlance data={{ mode: "course", course: extended }} access="2 years access" />);
    expect(html).toContain("Practice questions");
    expect(html).toContain("1,300");
    expect(html).toContain("tabular-nums");
    expect(html).not.toContain("360° mastery sets");
    expect(html).not.toContain("Paper 3");
    expect(html).toContain("2 years access");
  });

  it("renders nothing without a syllabus", () => {
    expect(renderToString(<CourseGlance data={null} access="x" />)).toBe("");
  });
});

describe("SyllabusExplorer", () => {
  it("a two-year course: year groups, numbered topics, counts, Extended tags on topics and sub-topics", () => {
    const html = renderToString(<SyllabusExplorer data={{ mode: "course", course: extended }} />);
    expect(html).toMatch(/MYP 4.*MYP 5/s);
    expect(html).toMatch(/1\.1<\/span><span class="rs-syl-title">Standard form/);
    expect(html).toMatch(/1\.2<\/span><span class="rs-syl-title">Surds<span class="rs-syl-tag">Extended/);
    expect(html).toMatch(/2\.1<\/span><span class="rs-syl-title">Quadratics/);
    expect(html).toContain("1,234");
    expect(html).toMatch(/The discriminant<span class="rs-syl-tag rs-syl-tag-sm">Extended/);
    expect(html).toContain("Topics and sub-topics tagged Extended are in Extended only, not in Standard.");
    // Native folds, and the toggle defaults to the full course.
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toMatch(/checked="" value="full"/);
    expect(html).toContain("What Extended adds");
    expect(html).toContain("Extended adds 1 topic and 1 sub-topic, with 32 questions Standard does not open.");
  });

  it("marks rows for the adds view: whole topics, topics with tagged sub-topics, and the rest", () => {
    const { container } = render(<SyllabusExplorer data={{ mode: "course", course: extended }} />);
    const flags = [...container.querySelectorAll("[data-topic]")].map((li) => [li.querySelector(".rs-syl-title")?.firstChild?.textContent, li.getAttribute("data-adds")]);
    expect(flags).toEqual([
      ["Standard form", null],
      ["Surds", "all"],
      ["Quadratics", "some"],
    ]);
    expect([...container.querySelectorAll("[data-sub][data-tag]")].map((li) => li.firstChild?.textContent)).toEqual(["The discriminant"]);
  });

  it("choosing the adds view opens what holds something to show", () => {
    const { container, getByLabelText } = render(<SyllabusExplorer data={{ mode: "course", course: extended }} />);
    const quadratics = container.querySelector<HTMLDetailsElement>('[data-adds="some"] details')!;
    expect(quadratics.open).toBe(false);
    fireEvent.click(getByLabelText("What Extended adds"));
    expect(quadratics.open).toBe(true);
    // A topic wholly in Extended stays folded: every sub-topic of it is new anyway.
    expect(container.querySelector<HTMLDetailsElement>('[data-adds="all"] details')!.open).toBe(false);
  });

  it("a Standard page has no toggle and no tags", () => {
    const html = renderToString(<SyllabusExplorer data={{ mode: "course", course: standard }} />);
    expect(html).not.toContain("rs-syl-toggle");
    expect(html).not.toContain("rs-syl-tag");
    expect(html).not.toContain("tagged");
  });

  it("a bundle or pass: one block per course, the first open, each linking to its page", () => {
    const html = renderToString(<SyllabusExplorer data={{ mode: "courses", courses: [extended, standard], compact: true }} />);
    expect(html.match(/class="rs-syl-course"/g)).toHaveLength(2);
    expect(html).toMatch(/<details open="" class="rs-syl-course">.*MYP 4–5 Extended Mathematics/s);
    expect(html).toContain('href="/resources/myp-standard-maths-4-5');
  });

  it("names and counts only", () => {
    const html = renderToString(<SyllabusExplorer data={{ mode: "course", course: extended }} />);
    expect(html).not.toMatch(/stem|answer|solution|markscheme/i);
  });
});

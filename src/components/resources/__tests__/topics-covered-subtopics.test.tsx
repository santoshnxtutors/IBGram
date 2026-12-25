import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CourseTopics } from "@/lib/resources/topics-covered";

import { TopicsCovered } from "../TopicsCovered";

/** Sub-topics render as a list of names; an Extended-only one carries the small tag. */

const course = (subtopics: CourseTopics["branches"][number]["topics"][number]["subtopics"]): CourseTopics => ({
  slug: "myp-extended-maths-4-5",
  title: "MYP 4–5 Extended Mathematics",
  branches: [{ title: "Algebra", count: 50, topics: [{ title: "Quadratics", year: 5, tag: null, count: 50, subtopics }] }],
  topics: 1,
  questions: 50,
  mocks: 0,
});

describe("TopicsCovered sub-topics", () => {
  it("tags an Extended sub-topic and says what the tag means", () => {
    const html = renderToString(
      <TopicsCovered data={{ mode: "course", course: course([{ title: "Factorising", tag: null }, { title: "Completing the square", tag: "Extended" }]) }} />,
    );
    expect(html).toMatch(/Factorising.*·.*Completing the square.*Extended/s);
    expect(html).toContain("Topics and sub-topics tagged Extended are in Extended only, not in Standard.");
  });

  it("keeps the plain list when nothing is tagged", () => {
    const html = renderToString(<TopicsCovered data={{ mode: "course", course: course([{ title: "Factorising", tag: null }, { title: "Graphs", tag: null }]) }} />);
    expect(html).toContain("Factorising");
    expect(html).toContain(" · ");
    expect(html).not.toContain("tagged");
  });
});

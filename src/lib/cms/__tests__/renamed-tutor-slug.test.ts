import { describe, expect, it } from "vitest";
import { matchRenamedTutorSlug } from "../renamed-tutor-slug";

const tutors = [
  { slug: "arti-goswami-ib-english-french-globalperspective-evm-tutor", displayName: "Arti Goswami" },
  { slug: "priya-vivek-ib-myp-dp-igcse-maths-science-tutor", displayName: "Priya Vivek" },
  { slug: "priya", displayName: "Priya" },
  { slug: "dr-ravi-mehndiratta-ib-igcse-biology-tutor", displayName: "Dr. Ravi Mehndiratta" },
  { slug: "amit-sharma-maths", displayName: "Amit Sharma" },
  { slug: "amit-sharma-physics", displayName: "Amit Sharma" },
];

describe("matchRenamedTutorSlug", () => {
  it("sends the two old slugs Search Console reported as 404 to the live profile", () => {
    expect(matchRenamedTutorSlug("arti-goswami-ib-english-french-tutor", tutors)).toBe(
      "arti-goswami-ib-english-french-globalperspective-evm-tutor",
    );
    expect(matchRenamedTutorSlug("priya-vivek-ib-myp-dp-igcse-maths-tutor", tutors)).toBe(
      "priya-vivek-ib-myp-dp-igcse-maths-science-tutor",
    );
  });

  it("prefers the longest name, so a one-word name never steals a fuller one", () => {
    expect(matchRenamedTutorSlug("priya-ib-english-tutor", tutors)).toBe("priya");
  });

  it("matches a name with punctuation, and a bare name", () => {
    expect(matchRenamedTutorSlug("dr-ravi-mehndiratta-biology", tutors)).toBe(
      "dr-ravi-mehndiratta-ib-igcse-biology-tutor",
    );
    expect(matchRenamedTutorSlug("Arti-Goswami", tutors)).toBe(
      "arti-goswami-ib-english-french-globalperspective-evm-tutor",
    );
  });

  it("is a 404, not a guess, when two tutors share the name or nobody fits", () => {
    expect(matchRenamedTutorSlug("amit-sharma-chemistry", tutors)).toBeNull();
    expect(matchRenamedTutorSlug("someone-else-ib-tutor", tutors)).toBeNull();
    expect(matchRenamedTutorSlug("artistic-goswami", tutors)).toBeNull();
    expect(matchRenamedTutorSlug("8403", tutors)).toBeNull();
  });

  it("never redirects a live slug to itself", () => {
    expect(matchRenamedTutorSlug("priya", tutors)).toBeNull();
  });
});

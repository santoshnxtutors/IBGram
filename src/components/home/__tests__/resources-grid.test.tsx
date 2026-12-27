import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ResourcesGrid, isIgcseOnly } from "../ResourcesGrid";

describe("isIgcseOnly", () => {
  it.each([
    ["IGCSE Maths Tutors in Mumbai", true],
    ["IGCSE tutors from IB Gram", true],
    ["IB and IGCSE Tutors in Dubai", false],
    ["IB Physics HL Tutor in Gurgaon", false],
    ["", false],
  ])("%s -> %s", (topic, expected) => {
    expect(isIgcseOnly(topic)).toBe(expected);
  });
});

describe("ResourcesGrid", () => {
  // The owner's rule: Resources are live, so no tile promises something that is not for sale.
  it.each(["IB Physics HL Tutor in Gurgaon", "IB and IGCSE Tutors in Dubai"])("%s: every link opens a live resource or its place in the shop", (topic) => {
    render(<ResourcesGrid topic={topic} />);
    // next/link drops the closing slash outside the app's config.
    const slugs = ["dp-maths-aa-hl", "dp-maths-ai-hl", "family-pass", ...["complete", "extended-maths", "standard-maths", "biology", "chemistry", "physics", "sciences"].map((s) => `myp-${s}-4-5`)];
    const shop = ["", "#try", "#ib-diploma", "#myp"];
    const allowed = new Set([...slugs.map((slug) => `/resources/${slug}`), ...shop.map((place) => `/resources${place}`)]);
    const links = screen.getAllByRole("link").map((link) => (link.getAttribute("href") ?? "").replace(/\/(#|$)/, "$1"));
    expect(new Set(links)).toEqual(allowed);
    expect(screen.queryByText(/^next$/i)).toBeNull();
    expect(screen.queryByText(/coming soon|written next|are next/i)).toBeNull();
  });

  // No IGCSE course is on sale yet, so an IGCSE-only page shows no shelf rather than IB courses.
  it("shows nothing on an IGCSE-only page", () => {
    const { container } = render(<ResourcesGrid topic="IGCSE Maths Tutors in Mumbai" />);
    expect(container.innerHTML).toBe("");
  });

  // The retired $2 starter products must not come back as tiles.
  it("links no retired starter product", () => {
    const { container } = render(<ResourcesGrid topic="IB Maths Tutor" />);
    expect(container.innerHTML).not.toMatch(/mock-paper-1|algebra-practice-test|0580-paper-2-mock|quadratics-question-bank|ia-toolkit|revision-planner/);
  });

  // Pricing v2 (24 Dec 2026): DP Maths is two courses, each SL + HL, and the Family Pass replaced the All-Access Pass.
  it("shows DP Maths as two SL + HL courses and the Family Pass, never the All-Access Pass", () => {
    const { container } = render(<ResourcesGrid topic="IB Maths Tutor" />);
    expect(screen.getByText("IB Maths AA (SL + HL)")).toBeTruthy();
    expect(screen.getByText("IB Maths AI (SL + HL)")).toBeTruthy();
    expect(container.innerHTML).toMatch(/\/resources\/family-pass/);
    expect(container.innerHTML).not.toMatch(/all-access-pass|dp-maths-a[ai]-sl\//);
  });
});

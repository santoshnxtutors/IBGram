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
  it.each(["IB Physics HL Tutor in Gurgaon", "IGCSE Maths Tutors in Mumbai"])("%s: every tile opens a live resource", (topic) => {
    render(<ResourcesGrid topic={topic} />);
    const tiles = screen.getAllByRole("heading", { level: 3 });
    for (const tile of tiles) {
      expect(tile.querySelector("a")?.getAttribute("href") ?? tile.parentElement?.parentElement?.querySelector("a")?.getAttribute("href")).toMatch(/^\/resources\/[a-z0-9-]+\/?$/); // next/link drops the slash outside the app's config
    }
    expect(screen.queryByText(/^next$/i)).toBeNull();
    expect(screen.queryByText(/coming soon|written next|are next/i)).toBeNull();
  });
});

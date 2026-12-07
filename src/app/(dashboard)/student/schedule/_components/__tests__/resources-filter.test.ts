import { describe, expect, it } from "vitest";

import { filterResources } from "../ResourcesList";

const rows = [
  { id: "1", title: "Past paper 2023", subject: "Maths AA HL", kind: "file", url: "/a" },
  { id: "2", title: "Lab write-up guide", subject: "Chemistry", kind: "link", url: null },
  { id: "3", title: "Reading list", subject: null, kind: "link", url: "/c" },
];

describe("filterResources", () => {
  it("matches title or subject, case-insensitive, and trims the query", () => {
    expect(filterResources(rows, "  PAST ").map((r) => r.id)).toEqual(["1"]);
    expect(filterResources(rows, "chem").map((r) => r.id)).toEqual(["2"]);
  });

  it("returns everything for an empty query and nothing for no match", () => {
    expect(filterResources(rows, "")).toHaveLength(3);
    expect(filterResources(rows, "physics")).toEqual([]);
  });
});

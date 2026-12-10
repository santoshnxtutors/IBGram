import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FilterChips } from "../FilterChips";
import { type FilterField, heldFields, parseFilters } from "../ledger-filters";

/**
 * A chip is only drawn for a field the viewer was handed. A clause on a money
 * field they do not hold (`?f=hourlyRate:gt:500` typed into the URL) gets no
 * chip, so the page never names the field or echoes the figure.
 */

const FIELDS: FilterField[] = [
  { key: "status", label: "Status", type: "text" },
  { key: "hourlyRate", label: "Hourly rate", type: "number", nullable: true, capability: "money.rates" },
];

const chips = (held: Set<string>) =>
  renderToString(
    <FilterChips
      clauses={parseFilters("hourlyRate:gt:500~status:is:active")}
      fields={heldFields(FIELDS, held)}
      basePath="/admin/tutors"
      query={{}}
    />,
  );

describe("filter chips and a money field", () => {
  it("draws no chip for a field the viewer does not hold", () => {
    const html = chips(new Set());

    expect(html).toContain("Status");
    expect(html).not.toMatch(/Hourly rate|hourlyRate|500/);
  });

  it("draws it for a viewer who holds it", () => {
    expect(chips(new Set(["money.rates"]))).toContain("Hourly rate");
  });
});

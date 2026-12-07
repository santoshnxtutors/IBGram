import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { StandingPanel, type StandingMeasure } from "../standing-panel";

const FULL: StandingMeasure[] = [
  { id: "quality", kind: "band", label: "Quality", band: 5, note: "Two more reviews reaches 6" },
  { id: "punctuality", kind: "track", label: "Punctuality", value: 92, note: "On time in 23 of your last 25" },
  { id: "reply", kind: "track", label: "Reply speed", value: 40, display: "9h avg", note: "Under 2 hours reaches band 5" },
  { id: "profile", kind: "track", label: "Profile", value: 100, tone: "ok", note: "Complete" },
];

describe("StandingPanel", () => {
  it("renders every measure with its mark and its one sentence", () => {
    render(<StandingPanel measures={FULL} />);

    for (const measure of FULL) {
      expect(screen.getByText(measure.label)).toBeInTheDocument();
      expect(screen.getByText(String(measure.note))).toBeInTheDocument();
    }

    // Quality is the 7-segment IB band; the rest are track meters.
    expect(screen.getByRole("img", { name: "Quality: band 5 of 7" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "92%" })).toBeInTheDocument();
    // A display overrides the derived figure without changing the meter.
    expect(screen.getByText("9h avg")).toBeInTheDocument();
    expect(screen.getByText("Band 5")).toBeInTheDocument();
  });

  it("does not throw for a brand-new tutor with no data at all", () => {
    const empty: StandingMeasure[] = [
      { id: "quality", kind: "band", label: "Quality" },
      { id: "punctuality", kind: "track", label: "Punctuality", value: null },
      { id: "reply", kind: "track", label: "Reply speed", value: undefined, note: null },
      { id: "profile", kind: "track", label: "Profile", value: null, max: 0 },
    ];

    expect(() => render(<StandingPanel measures={empty} />)).not.toThrow();

    expect(screen.getAllByText("—")).toHaveLength(4);
    // Each one still says why it is blank rather than showing a bare dash.
    expect(screen.getAllByText("Not enough yet to measure this.")).toHaveLength(4);
    // An unscored band is an EMPTY strip, never a good one.
    expect(screen.getByRole("img", { name: "Quality: band 0 of 7" })).toBeInTheDocument();
    // max: 0 would be a divide-by-zero; the meter clamps instead.
    expect(screen.getAllByRole("img", { name: "0%" }).length).toBeGreaterThan(0);
  });

  it("survives a NaN band without rendering it as a good score", () => {
    render(<StandingPanel measures={[{ id: "q", kind: "band", label: "Quality", band: Number.NaN }]} />);
    expect(screen.getByRole("img", { name: "Quality: band 0 of 7" })).toBeInTheDocument();
    // Not "Band NaN".
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("explains itself when there are no measures at all", () => {
    const { rerender } = render(<StandingPanel measures={[]} />);
    expect(screen.getByText(/appears here after your first few classes/i)).toBeInTheDocument();

    // null and undefined are the shapes a loader actually hands over.
    expect(() => rerender(<StandingPanel measures={null} />)).not.toThrow();
    expect(() => rerender(<StandingPanel />)).not.toThrow();
    expect(screen.getByText(/appears here after your first few classes/i)).toBeInTheDocument();
  });

  it("shows a skeleton while loading, not a spinner", () => {
    const { container } = render(<StandingPanel loading />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(container.querySelectorAll(".animate-pulse").length).toBe(4);
  });
});

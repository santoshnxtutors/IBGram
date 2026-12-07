import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BandStrip, Money, StatusDot, Timestamp, TrackMeter, formatRelative } from "../marks";

describe("BandStrip", () => {
  it("renders the IB 1-7 scale with an accessible label", () => {
    render(<BandStrip band={5} label="Quality" />);
    expect(screen.getByRole("img", { name: "Quality: band 5 of 7" })).toBeInTheDocument();
  });

  it("clamps out-of-range bands instead of drawing nonsense", () => {
    render(<BandStrip band={9} />);
    expect(screen.getByRole("img", { name: "band 7 of 7" })).toBeInTheDocument();
  });

  it("clamps negatives to zero", () => {
    render(<BandStrip band={-3} />);
    expect(screen.getByRole("img", { name: "band 0 of 7" })).toBeInTheDocument();
  });

  it("rounds a fractional band", () => {
    render(<BandStrip band={4.6} />);
    expect(screen.getByRole("img", { name: "band 5 of 7" })).toBeInTheDocument();
  });
});

describe("TrackMeter", () => {
  it("labels its percentage for screen readers", () => {
    render(<TrackMeter value={63} />);
    expect(screen.getByRole("img", { name: "63%" })).toBeInTheDocument();
  });

  it("clamps above 100 and below 0", () => {
    const { rerender } = render(<TrackMeter value={150} />);
    expect(screen.getByRole("img", { name: "100%" })).toBeInTheDocument();
    rerender(<TrackMeter value={-20} />);
    expect(screen.getByRole("img", { name: "0%" })).toBeInTheDocument();
  });

  it("survives a zero max without dividing by zero", () => {
    render(<TrackMeter value={5} max={0} />);
    expect(screen.getByRole("img", { name: "0%" })).toBeInTheDocument();
  });

  it("scales against a custom max", () => {
    render(<TrackMeter value={5} max={20} />);
    expect(screen.getByRole("img", { name: "25%" })).toBeInTheDocument();
  });
});

describe("StatusDot", () => {
  it("always ships the word with the dot, so colour is never the only signal", () => {
    render(<StatusDot tone="danger" label="Overdue" />);
    expect(screen.getByText("Overdue")).toBeInTheDocument();
  });
});

describe("Money", () => {
  it("formats with its symbol and two decimals", () => {
    render(<Money amount={1234.5} />);
    expect(screen.getByText("₹1,234.50")).toBeInTheDocument();
  });

  it("accepts a decimal string from Prisma", () => {
    render(<Money amount="1234.50" />);
    expect(screen.getByText("₹1,234.50")).toBeInTheDocument();
  });

  it("shows an em dash rather than NaN for missing values", () => {
    const { rerender } = render(<Money amount={null} />);
    expect(screen.getByText("—")).toBeInTheDocument();
    rerender(<Money amount={undefined} />);
    expect(screen.getByText("—")).toBeInTheDocument();
    rerender(<Money amount="not-a-number" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("formats zero rather than treating it as empty", () => {
    render(<Money amount={0} />);
    expect(screen.getByText("₹0.00")).toBeInTheDocument();
  });
});

describe("formatRelative", () => {
  const now = new Date("2026-11-07T12:00:00Z");

  it("reads naturally across each unit", () => {
    expect(formatRelative(new Date("2026-11-07T11:59:30Z"), now)).toBe("just now");
    expect(formatRelative(new Date("2026-11-07T11:58:00Z"), now)).toBe("2m ago");
    expect(formatRelative(new Date("2026-11-07T09:00:00Z"), now)).toBe("3h ago");
    expect(formatRelative(new Date("2026-11-04T12:00:00Z"), now)).toBe("3d ago");
    expect(formatRelative(new Date("2026-09-07T12:00:00Z"), now)).toBe("2mo ago");
    expect(formatRelative(new Date("2024-11-07T12:00:00Z"), now)).toBe("2y ago");
  });

  it("handles the future without a negative number", () => {
    expect(formatRelative(new Date("2026-11-07T14:00:00Z"), now)).toBe("in 2h");
    expect(formatRelative(new Date("2026-11-07T12:00:10Z"), now)).toBe("in a moment");
  });
});

describe("Timestamp", () => {
  it("carries the absolute IST value for hover and screen readers", () => {
    render(<Timestamp value="2026-11-07T06:30:00Z" />);
    const time = screen.getByText(/ago|just now/);
    expect(time.getAttribute("title")).toMatch(/IST$/);
    expect(time.getAttribute("datetime")).toBe("2026-11-07T06:30:00.000Z");
  });

  it("shows an em dash for missing or invalid input", () => {
    const { rerender } = render(<Timestamp value={null} />);
    expect(screen.getByText("—")).toBeInTheDocument();
    rerender(<Timestamp value="rubbish" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

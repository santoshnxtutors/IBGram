import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { weekStrip, type WeekClassInput } from "@/lib/student/week";

import { WeekStrip } from "../week-strip";

/**
 * Home's "This week" (docs/designstudent.md §6.3): a bar per class, three at
 * most then "+n", a flag on a day homework is due, a legend that says what
 * both mean, and one line of totals.
 */
const IST = "Asia/Kolkata";
const NOW = "2026-03-04T06:00:00Z"; // 11:30 on Wednesday 4 March in India

const at = (id: string, iso: string, status = "scheduled"): WeekClassInput => ({
  id,
  subject: "Physics HL",
  scheduledAt: iso,
  status,
});

describe("the week strip", () => {
  it("draws a bar per class, three at most, and counts the rest", () => {
    const classes = ["09", "10", "11", "12"].map((hour, index) => at(`c${index}`, `2026-03-05T${hour}:00:00Z`));
    const { container } = render(<WeekStrip days={weekStrip(classes, NOW, IST)} />);

    expect(container.querySelectorAll("[title^='Physics HL']")).toHaveLength(3);
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.getByText("4 classes")).toBeInTheDocument();
  });

  it("flags the day homework is due, explains the flag, and says it to a screen reader", () => {
    const days = weekStrip([at("a", "2026-03-05T10:00:00Z")], NOW, IST, ["2026-03-06T10:00:00Z"]);
    render(<WeekStrip days={days} />);

    expect(screen.getByText("Homework due")).toBeInTheDocument();
    expect(screen.getByText("1 class · 1 due")).toBeInTheDocument();
    expect(screen.getByText(/Fri 6: no classes\. Homework due: 1\./)).toBeInTheDocument();
  });

  it("keeps each day's sentence exactly as it was when nothing is due", () => {
    render(<WeekStrip days={weekStrip([at("a", "2026-03-05T10:00:00Z")], NOW, IST)} />);
    expect(screen.getByText("Thu 5: Physics HL at 15:30, Scheduled.")).toBeInTheDocument();
    expect(screen.queryByText("Homework due")).toBeNull();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Play } from "@/lib/resources/room-graph";

import { RoomGraph } from "../suite/RoomGraph";

const figure: Play = {
  plain: true,
  circles: [["0", "0", "5"]],
  shapes: [
    { at: [["-3", "-4"], ["5*cos(p*pi/180)", "5*sin(p*pi/180)"], ["3", "-4"]], open: true },
    { at: [["-3", "-4"], ["3", "-4"]], dashed: true },
  ],
  points: [["-3", "-4"], ["5*cos(p*pi/180)", "5*sin(p*pi/180)"], ["3", "-4"]],
  names: ["A", "P", "B"],
  params: [{ name: "p", label: "Where P is, in degrees", min: 10, max: 170, step: 5, value: 90 }],
  xRange: [-10, 10],
  yRange: [-6, 6],
  readouts: [{ label: "Height of P", value: "{5*sin(p*pi/180)}" }],
  task: "Move P round the circle.",
};

describe("a figure the student moves", () => {
  it("draws the circle, the shapes and the names, and moves with the slider", () => {
    const { container } = render(<RoomGraph play={figure} />);
    expect(container.querySelectorAll("ellipse")).toHaveLength(1);
    for (const name of ["A", "P", "B"]) expect(screen.getByText(name)).toBeInTheDocument();
    // No axes, no numbers along them.
    expect(container.querySelectorAll("line")).toHaveLength(0);
    const lines = () => [...container.querySelectorAll("svg path")].map((p) => p.getAttribute("d"));
    const [before, still] = lines();
    expect(before).not.toMatch(/Z$/);
    expect(still).toMatch(/Z$/);
    expect(screen.getByText("5")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Where P is/), { target: { value: "30" } });
    expect(screen.getByText("2.5")).toBeInTheDocument();
    expect(lines()[0]).not.toBe(before);
    expect(lines()[1]).toBe(still);
  });
});

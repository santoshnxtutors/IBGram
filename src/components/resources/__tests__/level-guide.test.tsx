import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { profileFor } from "@/lib/resources/subjects";
import { LevelGuide } from "../suite/LevelGuide";

afterEach(cleanup);

const rows = [
  { key: "A", name: "Knowing and understanding", got: 12, max: 20 },
  { key: "B", name: "Investigating patterns", got: 1, max: 4 },
  { key: "C", name: "Communicating", got: 0, max: 0 },
  { key: "D", name: "Applying mathematics in real-life contexts", got: 20, max: 20 },
];
const maths = profileFor("Mathematics");
const press = (key: string) => fireEvent.click(screen.getByRole("button", { name: `Criterion ${key}` }));

describe("LevelGuide", () => {
  it("opens one criterion at a time, marks the student's band and says how to reach the next", () => {
    render(<LevelGuide rows={rows} profile={maths} />);
    expect(screen.queryByText("You are about here")).toBeNull();
    press("A");
    expect(screen.getByText("You are about here").closest("li")).toHaveTextContent("5–6");
    expect(screen.getByText("To reach 7–8:")).toBeInTheDocument();
    expect(screen.queryByText(/first hint/)).toBeNull();
    press("D");
    expect(screen.getByText("To stay at the top:")).toBeInTheDocument();
    expect(screen.getAllByText("You are about here")).toHaveLength(1);
    press("D");
    expect(screen.queryByText("You are about here")).toBeNull();
  });

  it("warns when the level rests on a few marks, and still helps before any work", () => {
    render(<LevelGuide rows={rows} profile={maths} openOn="B" />);
    expect(screen.getByText("This comes from only 4 marks of work, so take it as a first hint.")).toBeInTheDocument();
    press("C");
    expect(screen.getByText("A good first step:")).toBeInTheDocument();
    expect(screen.queryByText("You are about here")).toBeNull();
  });
});

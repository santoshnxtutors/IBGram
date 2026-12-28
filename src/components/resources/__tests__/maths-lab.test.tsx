import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { labErrors } from "@/lib/resources/lab";

import { GraphTool } from "../GraphTool";
import { Argand } from "../lab/Argand";
import { LabInNote, MathsLab } from "../lab/MathsLab";
import { Space } from "../lab/Space";
import { exact, radians, UnitCircle } from "../lab/UnitCircle";

const drawn = vi.hoisted(() => ({ curves: [] as ((x: number) => number)[] }));
vi.mock("jsxgraph", () => {
  const board = { on: () => undefined, suspendUpdate: () => undefined, unsuspendUpdate: () => undefined, removeObject: () => undefined, resizeContainer: () => undefined, getBoundingBox: () => [-5, 5, 5, -5], create: (kind: string, [f]: [(x: number) => number]) => (kind === "functiongraph" && drawn.curves.push(f), {}) };
  return { default: { JSXGraph: { initBoard: () => board, freeBoard: () => undefined } } };
});

beforeEach(() => window.localStorage.clear());
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const row = (n: number) => screen.getByRole("textbox", { name: new RegExp(`^Row ${n}`) });

describe("maths lab: 3D space", () => {
  it("draws what is typed, says how it meets only when asked, and helps with a row it cannot read", () => {
    render(<Space width={600} rows={["(0,0,0) + t(0,0,1)", "x + y + z = 3"]} />);
    expect(screen.getByRole("img", { name: /1: a line.*2: a plane/ })).toBeInTheDocument();
    expect(screen.queryByText(/they meet at/)).toBeNull();
    press("Show how they meet");
    expect(screen.getByText(/they meet at \(0, 0, 3\)/)).toBeInTheDocument();
    fireEvent.change(row(2), { target: { value: "hello" } });
    expect(screen.getByText(/Type a point/)).toBeInTheDocument();
  });

  it("turns by button, by key and by hand", () => {
    const { container } = render(<Space width={600} />);
    const picture = screen.getByRole("img");
    const seen = () => container.querySelector("svg[role=img]")!.innerHTML;
    const views = ["Top", "Bottom", "Front", "Side", "3D"].map((v) => {
      press(v);
      expect(screen.getByRole("button", { name: v })).toHaveAttribute("aria-pressed", "true");
      return seen();
    });
    expect(new Set(views).size).toBe(5);
    fireEvent.keyDown(picture, { key: "ArrowLeft" });
    expect(seen()).not.toBe(views[4]);
    expect(screen.getByRole("button", { name: "3D" })).toHaveAttribute("aria-pressed", "false");
    const before = seen();
    // jsdom has no PointerEvent: a mouse event under the pointer's name carries the place.
    const at = (type: string, clientX: number, clientY: number) => fireEvent(picture, new MouseEvent(type, { clientX, clientY, bubbles: true }));
    at("pointerdown", 10, 10);
    at("pointermove", 60, 30);
    expect(seen()).not.toBe(before);
  });

  it("gives any other letter a slider that moves the picture", () => {
    const { container } = render(<Space width={600} rows={["z = a(x^2 + y^2)/4 - 3"]} />);
    const before = container.querySelectorAll("polygon").length;
    fireEvent.change(screen.getByRole("slider", { name: /^a/ }), { target: { value: "8" } });
    expect(container.querySelectorAll("polygon").length).toBeLessThan(before);
    press("Two planes");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(row(1)).toHaveValue("x + y + z = 2");
  });
});

describe("maths lab: unit circle", () => {
  it("knows exact values and radians", () => {
    expect([exact("sin", 30), exact("cos", 135), exact("tan", 60), exact("tan", 90), exact("sin", 180)]).toEqual(["1/2", "−√2/2", "√3", "has no value", "0"]);
    expect([radians(30), radians(135), radians(180), radians(-90), radians(360), radians(0)]).toEqual(["π/6 rad", "3π/4 rad", "π rad", "−π/2 rad", "2π rad", "0 rad"]);
    expect(exact("sin", 50)).toBe("≈ 0.766");
  });
  it("moves with the slider, the angle buttons and the keys", () => {
    render(<UnitCircle width={700} />);
    press("150°");
    expect(screen.getByText("Quadrant 2")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("img"), { key: "ArrowRight" });
    expect(screen.getByRole("slider")).toHaveValue("155");
    fireEvent.change(screen.getByRole("slider"), { target: { value: "270" } });
    expect(screen.getByText("On an axis")).toBeInTheDocument();
  });
});

describe("maths lab: complex numbers", () => {
  it("adds, multiplies, and finds powers and roots", () => {
    render(<Argand width={600} />);
    expect(screen.getByText("zw = 0.5 + 4i")).toBeInTheDocument();
    press("Add");
    expect(screen.getByText("z + w = 3 + 2.5i")).toBeInTheDocument();
    press("Powers");
    expect(screen.getByText(/z² = 3 \+ 4i/)).toBeInTheDocument();
    press("Roots");
    fireEvent.change(screen.getByLabelText("z: real part"), { target: { value: "-1" } });
    fireEvent.change(screen.getByLabelText("z: imaginary part"), { target: { value: "0" } });
    expect(screen.getByText(/0\.5 \+ 0\.87i,\s+−1,\s+0\.5 − 0\.87i/)).toBeInTheDocument();
    expect(screen.queryByLabelText("w: real part")).toBeNull();
  });
});

describe("maths lab: window and notes", () => {
  it("holds the three tools", async () => {
    render(<MathsLab open onClose={() => undefined} />);
    const tabs = within(await screen.findByRole("tablist", { name: "Maths lab tools" }));
    fireEvent.click(tabs.getByRole("tab", { name: "Unit circle" }));
    expect(screen.getByRole("img", { name: /^Unit circle/ })).toBeInTheDocument();
    fireEvent.click(tabs.getByRole("tab", { name: "Complex numbers" }));
    expect(screen.getByRole("img", { name: /^Complex plane/ })).toBeInTheDocument();
  });
  it("never opens wider than a phone's screen", async () => {
    const was = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    render(<MathsLab open onClose={() => undefined} />);
    await screen.findByRole("tablist", { name: "Maths lab tools" });
    expect(screen.getByRole("dialog", { name: "Maths lab" })).toHaveStyle({ width: "366px", left: "12px" });
    Object.defineProperty(window, "innerWidth", { value: was, configurable: true });
  });
  it("starts a note's picture where the note says, and checks it before upload", () => {
    render(<LabInNote lab={{ tool: "space", rows: ["z = k"], view: "Front", values: { k: 2 }, task: "Move k." }} />);
    expect(screen.getByText("Try it: Move k.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Front" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("slider", { name: /^k/ })).toHaveValue("2");
    expect(labErrors({ tool: "space", rows: ["z = k"], task: "T" })).toEqual([]);
    expect(labErrors({ tool: "space", rows: ["what"], task: "" }).length).toBe(2);
    expect(labErrors({ tool: "circle", angle: 900, task: "T" })).toHaveLength(1);
  });
});

describe("the 2D graph takes any letter", () => {
  it("gives a and b in ax^2 + b a slider each, and redraws as they move", async () => {
    render(<GraphTool open onClose={() => undefined} />);
    const first = await screen.findByDisplayValue("x^2 - 3");
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.change(first, { target: { value: "y = ax^2 + b" } });
    expect(screen.getAllByRole("slider")).toHaveLength(2);
    fireEvent.change(screen.getByRole("slider", { name: /^a/ }), { target: { value: "-2" } });
    fireEvent.change(screen.getByRole("slider", { name: /^b/ }), { target: { value: "3" } });
    await waitFor(() => expect(drawn.curves.at(-1)?.(2)).toBe(-5));
    fireEvent.change(first, { target: { value: "2sin(x) + ln(x)" } });
    expect(screen.queryByRole("slider")).toBeNull();
  });
});

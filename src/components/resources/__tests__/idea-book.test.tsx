import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DeepPage } from "@/lib/resources/deep-pages";

import { DeepPage as PageView, firstState } from "../suite/DeepPage";
import { IdeaBook } from "../suite/IdeaBook";

const base = { alt: "A tray", title: "Tilt it" };
const pages: DeepPage[] = [
  { ...base, name: "Feel it", level: "simple", scene: "plane-tilt", controls: [{ kind: "slide", key: "t", label: "Tilt", min: -45, max: 45, step: 5, value: 0 }], read: [{ label: "Tray", value: "[[tilt]]" }], look: "They tilt together." },
  { ...base, name: "Discover", level: "full", scene: "plane-stack", title: "Stack" },
  { ...base, name: "Why", level: "deep", scene: "plane-intercepts", title: "Why so", steps: [{ q: "Q1", a: "A1", line: "L1" }, { q: "Q2", a: "A2", line: "L2" }], end: "Done." },
];
const book = (level: "simple" | "full" | "deep") => render(<IdeaBook pages={pages} title="Planes" level={level}><p>Three ways</p></IdeaBook>);
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the pages of an idea", () => {
  it("opens on the box as it was, and loads no picture before it is asked for", () => {
    book("full");
    expect(screen.getByText("Three ways")).toBeVisible();
    expect(screen.getByText("Page 1 of 4")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  });

  it("rests where the level ends, and can always go deeper", async () => {
    book("simple");
    press(/^Next/);
    await screen.findByRole("img");
    expect(screen.getByText("You have the idea.")).toBeInTheDocument();
    press(/^Go deeper.*Discover/);
    expect(screen.queryByText("You have the idea.")).toBeNull();
    press(/^Go deeper.*Why/);
    press("Read again");
    expect(screen.getByText("Three ways")).toBeVisible();
  });

  it("rests after the Full pages, and nowhere In depth", () => {
    const { rerender } = book("full");
    press(/Discover/);
    expect(screen.getByText("You can use it now.")).toBeInTheDocument();
    rerender(<IdeaBook pages={pages} title="Planes" level="deep"><p>Three ways</p></IdeaBook>);
    expect(screen.queryByText("You can use it now.")).toBeNull();
    expect(screen.getByRole("button", { name: /^Next.*Why/ })).toBeInTheDocument();
  });

  it("keeps a page as it was left", async () => {
    book("deep");
    press(/^Next/);
    fireEvent.change(await screen.findByRole("slider"), { target: { value: "25" } });
    press("Back");
    press(/^Next/);
    expect(screen.getByRole("slider")).toHaveValue("25");
  });
});

describe("one deeper page", () => {
  it("fills the gaps as the picture moves, and says what it shows only after they saw it", () => {
    render(<PageView page={pages[0]} />);
    expect(firstState(pages[0])).toEqual({ t: 0 });
    expect(screen.queryByText("They tilt together.")).toBeNull();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "-30" } });
    expect(screen.getByText("30°")).toBeInTheDocument();
    expect(screen.getByText("They tilt together.")).toBeInTheDocument();
  });

  it("waits for a guess before it shows the test", () => {
    render(<PageView page={{ ...pages[0], guess: { ask: "What happens?", options: ["This", "That"], then: "Try it." }, readBeside: true }} />);
    expect(screen.queryByText("Try it.")).toBeNull();
    press("That");
    expect(screen.getByText("Try it.")).toBeInTheDocument();
    expect(screen.queryByText("What happens?")).toBeNull();
  });

  it("opens a reason one answer at a time, and keeps its lines", () => {
    render(<PageView page={pages[2]} />);
    const lines = () => within(screen.getByRole("list", { name: "What we know so far" })).queryAllByRole("listitem").length;
    expect([screen.queryByText("A1"), lines()]).toEqual([null, 0]);
    press("Show the answer");
    expect([!!screen.getByText("A1"), lines()]).toEqual([true, 1]);
    press("Next question");
    press("Show the answer");
    press("Finish");
    expect([!!screen.getByText("Done."), lines()]).toEqual([true, 2]);
    press("Start again");
    expect(lines()).toBe(0);
  });

  it("takes a typed point, a sample point, and no half-typed one", async () => {
    render(
      <PageView
        page={{ ...base, name: "Lift", level: "deep", scene: "plane-lift", say: { ours: "Value [[value]]: ours", above: "Value [[value]]: [[away]] above", below: "Value [[value]]: below" }, controls: [{ kind: "choose", options: [{ label: "first", set: { x: 0, y: 0, z: 0 } }, { label: "second", set: { x: 3, y: 4, z: 5 } }] }, { kind: "type", label: "Your point", keys: ["x", "y", "z"] }] }}
      />,
    );
    const said = () => screen.getAllByRole("status")[0].textContent;
    press("second");
    expect(said()).toBe("Value 21: 5 units above");
    expect(screen.getByLabelText("x")).toHaveValue(3);
    fireEvent.change(screen.getByLabelText("x"), { target: { value: "" } });
    expect(said()).toBe("Value 21: 5 units above");
    for (const [k, v] of [["x", "6"], ["y", "1"], ["z", "-1"]]) fireEvent.change(screen.getByLabelText(k), { target: { value: v } });
    await waitFor(() => expect(said()).toBe("Value 6: ours"));
  });
});

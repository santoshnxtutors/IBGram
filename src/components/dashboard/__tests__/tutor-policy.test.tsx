/**
 * TutorPolicy — the two defects W1-05 named, plus the calculator behind them.
 *
 * The fault was not a style preference. `/tutor/policy` shipped TWO `h1`
 * elements: the route's `PageTitle` emits one, and this block emitted a second
 * inside its own gradient hero. A second `h1` is a real accessibility defect —
 * a screen-reader user navigating by heading lands on two page titles and has
 * no way to tell which one is the page — and nothing in this repo catches it:
 * not typecheck, not eslint, not the e2e axe pass, because axe does not flag
 * multiple `h1`s. So it is caught here, by rendering.
 *
 * The second half is the column. This block set `mx-auto max-w-3xl` while the
 * `PageTitle`, `SecurityPanel` and "Closing your account" panels around it run
 * the full page width, so the policy content stepped in at 48rem and back out
 * again — the visible ledge in the auditor's note. The guard asserts the
 * absence of the centring, because the correct behaviour is to inherit the
 * page column and "inherits" is not a thing you can assert positively.
 *
 * The calculator is the only logic in the file and it is a money-shaped
 * question a tutor will act on, so each mode's arithmetic is pinned, including
 * the inputs a person actually types: blank, and negative.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TutorPolicy } from "../TutorPolicy";

const toggle = (name: "Home tuition" | "Online") => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("TutorPolicy", () => {
  it("renders no h1 of its own, because the route's PageTitle owns the only one", () => {
    const { container } = render(<TutorPolicy />);

    expect(
      container.querySelectorAll("h1").length,
      "TutorPolicy emitted an h1. policy/page.tsx already renders PageTitle, which emits " +
        "<h1 class=\"ac-title\">, so any h1 here is the second one on the route.",
    ).toBe(0);

    // Every heading it does emit sits under that h1: Section gives h2, the
    // split rows give h3. A jump straight to h3, or back up to h1, is the
    // same navigation defect in a different place.
    const levels = [...container.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((node) => node.tagName);
    expect(levels.length).toBeGreaterThan(3);
    expect([...new Set(levels)].sort()).toEqual(["H2", "H3"]);
  });

  it("inherits the page column instead of centring itself narrower than its neighbours", () => {
    const { container } = render(<TutorPolicy />);
    const root = container.firstElementChild as HTMLElement;

    expect(root.className).not.toMatch(/\bmx-auto\b/);
    expect(
      root.className,
      "a max-w- on the root is the 48rem ledge: PageTitle and SecurityPanel around it are full width.",
    ).not.toMatch(/\bmax-w-/);
  });

  it("keeps the retired gradient look out", () => {
    // The hero carried a `bg-linear-to-br` band, a blurred bloom and a
    // `shadow-xl`. The surface is hairline-and-label now; a gradient coming
    // back is the redesign being undone one section at a time.
    const { container } = render(<TutorPolicy />);
    const markup = container.innerHTML;

    for (const retired of ["bg-linear-to", "rounded-3xl", "shadow-xl", "blur-2xl"]) {
      expect(markup, `${retired} is back in TutorPolicy.`).not.toContain(retired);
    }
  });

  it("splits a home fee 50-50 for month 1 and hands all of it over from month 2", () => {
    render(<TutorPolicy />);
    type(/Monthly fee for the student/, "20000");

    // Month 1 is 50-50, so both figures are the same number — asserting two
    // of them is what proves it is a half and not, say, a 70/30 applied to
    // the wrong mode.
    expect(screen.getAllByText("₹10,000")).toHaveLength(2);
    expect(screen.getByText("₹20,000")).toBeInTheDocument();
  });

  it("keeps 70% of an online fee and scales the month by the slider", () => {
    render(<TutorPolicy />);
    toggle("Online");
    type(/Fee per class/, "1000");

    expect(screen.getByText("₹700")).toBeInTheDocument();
    expect(screen.getByText("₹300")).toBeInTheDocument();
    // 4 classes a week, 4 weeks: 700 x 16.
    expect(screen.getByText("₹11,200")).toBeInTheDocument();

    type(/Classes per week/, "10");
    expect(screen.getByText("₹28,000")).toBeInTheDocument();
    expect(screen.getByText("10 a week × 4 weeks")).toBeInTheDocument();
  });

  it("draws the split bar from the same constant as the figures", () => {
    // The old bar was a div with a hardcoded 70-percent width utility and the
    // words "70%" typed beside it. Two hardcoded 70s and a third in the maths
    // is three places to forget, so the meter and both labels now read the one
    // share constant. (The utility is spelled out in prose rather than written
    // as a class: Tailwind scans comments and extracts what looks like one.)
    render(<TutorPolicy />);
    toggle("Online");

    expect(screen.getByRole("img", { name: "70%" })).toBeInTheDocument();
    expect(screen.getByText("You · 70%")).toBeInTheDocument();
    expect(screen.getByText("IB Gram · 30%")).toBeInTheDocument();
  });

  it("shows zero rather than NaN for a blank or negative fee", () => {
    // A cleared number input hands back "", and a tutor can type "-" before
    // the digits. Both used to be the shortest route to "₹NaN" on a page
    // about money.
    render(<TutorPolicy />);
    toggle("Online");

    type(/Fee per class/, "");
    expect(screen.getAllByText("₹0")).toHaveLength(3);
    expect(document.body.textContent).not.toContain("NaN");

    type(/Fee per class/, "-500");
    expect(screen.getAllByText("₹0")).toHaveLength(3);
  });

  it("opens one FAQ at a time and closes the one that was open", () => {
    render(<TutorPolicy />);
    const first = screen.getByRole("button", { name: /How is home tuition shared/ });

    // The first is open on arrival, so the page never starts as five closed
    // rows with nothing to read.
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/split 50-50/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /When do I get paid/ }));
    expect(first).toHaveAttribute("aria-expanded", "false");
    // Matched on the bank-holiday sentence, which is unique to the answer:
    // "deposited on 1 October" also appears in the payouts row above.
    expect(screen.getByText(/next working day/)).toBeInTheDocument();
  });
});

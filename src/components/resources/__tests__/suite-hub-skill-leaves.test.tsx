import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { mypDashboard } from "./suite-fixtures";

/**
 * Mastery bank, "By skill": a skill with no questions in this course or tier is hidden,
 * not listed as "Coming soon". A family or group with nothing left is hidden too.
 */

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/app/(dashboard)/student/resources/suite-actions", () => ({
  bankQuestionsAction: vi.fn(),
  checkSuiteQuestionAction: vi.fn(),
  revealSuitePartAction: vi.fn(),
  masterySetAction: vi.fn(),
  rungQuestionsAction: vi.fn(),
  submitSuiteSetAction: vi.fn(),
  startMockAction: vi.fn(),
  saveMockAction: vi.fn(),
  submitMockAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ saveTicksAction: vi.fn(), reportMistakeAction: vi.fn() }));

const { SuiteHub } = await import("../suite/SuiteHub");

const leaf = (path: string, title: string, total: number) => ({ path, title, total, share: 0, tried: 0, mastered: false });

beforeAll(() => {
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("Mastery bank by skill", () => {
  it("hides skills, groups and families that have no questions", async () => {
    const dash = mypDashboard();
    dash.skills = [
      {
        slug: "algebraic-fluency",
        title: "Algebraic fluency",
        subs: [
          { slug: "solving", title: "Solving", leaves: [leaf("a/s/linear", "Solve linear equations", 6), leaf("a/s/square", "Complete the square", 0)] },
          { slug: "logs", title: "Logarithms", leaves: [leaf("a/l/laws", "Laws of logarithms", 0)] },
        ],
      },
      { slug: "networks", title: "Networks", subs: [{ slug: "paths", title: "Paths", leaves: [leaf("n/p/euler", "Euler paths", 0)] }] },
    ];
    render(<SuiteHub slug="myp-standard-maths-4-5" title="MYP" dash={dash} examPath="/exam/x" />);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("navigation", { name: /sections/ })).getByRole("button", { name: /Mastery bank/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "By skill" }));
    });

    expect(screen.getByText("Solve linear equations")).toBeInTheDocument();
    expect(screen.queryByText("Complete the square")).toBeNull();
    expect(screen.queryByText("Logarithms")).toBeNull();
    expect(screen.queryByText("Networks")).toBeNull();
    expect(screen.queryByText("Coming soon")).toBeNull();
  });
});

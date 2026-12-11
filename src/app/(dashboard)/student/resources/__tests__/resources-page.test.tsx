import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Resources, announced before it is built: it must say plainly what is coming
 * and point at what already works, with no dead buttons.
 */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { default: StudentResourcesPage } = await import("../page");

describe("Resources", () => {
  it("names the page and says it is coming", () => {
    render(<StudentResourcesPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Resources" })).toBeInTheDocument();
    expect(screen.getAllByText("Coming soon").length).toBeGreaterThan(0);
  });

  it("lists test papers, mock exams, AI practice tests and revision notes", () => {
    render(<StudentResourcesPage />);
    for (const name of ["Test papers", "Mock exams", "AI practice tests", "Revision notes"]) {
      const card = screen.getByRole("heading", { level: 3, name }).closest("li")!;
      expect(within(card).getByText("Coming soon")).toBeInTheDocument();
    }
  });

  it("points at what already works instead of a dead end", () => {
    render(<StudentResourcesPage />);
    expect(screen.getByRole("link", { name: "Open shared files" })).toHaveAttribute(
      "href",
      "/student/schedule/#resources",
    );
    expect(screen.getByRole("link", { name: "Message a tutor" })).toHaveAttribute("href", "/student/messages");
    // Nothing on the page pretends to work yet: no buttons at all.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

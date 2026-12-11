import type { ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * The "Open Book" kit, rendered: the header chips, the jump bar, a face that
 * loses its photo, and the work list (the Shelf has its own file). Each test pins something a
 * student or parent would see go wrong — a "0 of 0 topics", a broken-image
 * glyph, a count with no words, a list that hides what it cut.
 */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { StatChips } = await import("../stats");
const { JumpBar } = await import("../jump-bar");
const { PersonFace } = await import("../marks");
const { WorkColumn } = await import("../work-column");

describe("the header chips", () => {
  it("reads as a figure and its words, and links where there is somewhere to go", () => {
    render(
      <StatChips
        items={[
          { id: "unread", value: 2, label: "unread messages", href: "/student/messages" },
          { id: "attendance", value: "90%", label: "attendance" },
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "2 unread messages" })).toHaveAttribute("href", "/student/messages");
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /attendance/ })).toBeNull();
  });

  it("renders nothing at all when there are no figures", () => {
    const { container } = render(<StatChips items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the jump bar", () => {
  it("is a labelled set of anchors to the page's sections", () => {
    render(
      <JumpBar
        links={[
          { id: "upcoming", label: "Upcoming" },
          { id: "homework", label: "Homework", count: 2, attention: true },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "On this page" });
    expect(within(nav).getByRole("link", { name: /^Upcoming/ })).toHaveAttribute("href", "#upcoming");
    // The orange dot is the glance; the words are what a screen reader hears.
    const homework = within(nav).getByRole("link", { name: /homework/i });
    expect(homework).toHaveAttribute("href", "#homework");
    expect(homework).toHaveTextContent("2");
    expect(homework).toHaveTextContent("(needs you)");
  });

  it("marks the first section current before anything scrolls", () => {
    render(
      <JumpBar
        links={[
          { id: "a", label: "First" },
          { id: "b", label: "Second" },
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "First" })).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("link", { name: "Second" })).not.toHaveAttribute("aria-current");
  });

  it("is not drawn for a page with a single section", () => {
    const { container } = render(<JumpBar links={[{ id: "only", label: "Only" }]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("a face", () => {
  it("falls back to initials when the photo does not load, not to a broken-image glyph", () => {
    const { container } = render(<PersonFace name="Ajay Vatsyayan" detail="Maths" photoUrl="/uploads/gone.jpg" />);
    const photo = container.querySelector("img");
    expect(photo).not.toBeNull();
    // Google-hosted photos refuse a hotlink that carries a referrer.
    expect(photo).toHaveAttribute("referrerpolicy", "no-referrer");

    fireEvent.error(photo!);

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("AV")).toBeInTheDocument();
    expect(screen.getByText("Ajay Vatsyayan")).toBeInTheDocument();
  });

  it("shows initials straight away when there is no photo", () => {
    const { container } = render(<PersonFace name="Meera Shah" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("MS")).toBeInTheDocument();
  });
});

describe("the work list", () => {
  it("reads as good news when empty", () => {
    render(<WorkColumn items={[]} empty="Your next class is in the card above." />);
    expect(screen.getByText("You're all caught up.")).toBeInTheDocument();
    expect(screen.getByText("Your next class is in the card above.")).toBeInTheDocument();
  });

  it("says how many it cut, instead of passing five off as the whole list", () => {
    const items = Array.from({ length: 7 }, (_, index) => ({ id: `w${index}`, title: `Task ${index + 1}` }));
    render(<WorkColumn items={items} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByText(/2 more items need you/)).toBeInTheDocument();
  });
});

import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * The Shelf (docs/designstudent.md §6.3): each subject a book spine, filled to
 * topics covered, with the band on top. Each test pins something a student or
 * parent would see go wrong: a "0 of 0 topics", a band of 9, a picture with no
 * words for a screen reader, a column that is not the target it looks like.
 */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { Shelf, shortSubject } = await import("../shelf");

describe("the Shelf", () => {
  const table = () => screen.getByRole("table", { name: /your subjects/i });
  const row = (name: RegExp) => within(table()).getByRole("row", { name });

  it("gives a screen reader the band and the topics, never a bare picture", () => {
    render(
      <Shelf
        href="/student/schedule/#where-you-are"
        subjects={[
          { subject: "Physics HL", band: 6, topicsCovered: 14, topicsTotal: 19 },
          { subject: "Chemistry SL", band: 4, topicsCovered: 3, topicsTotal: 0 },
          { subject: "Economics HL", band: null },
        ]}
      />,
    );

    expect(within(row(/physics hl/i)).getByText("6 of 7")).toBeInTheDocument();
    expect(within(row(/physics hl/i)).getByText("14 of 19")).toBeInTheDocument();
    expect(within(row(/economics hl/i)).getByText("Not graded yet")).toBeInTheDocument();
  });

  it("never says 0 of 0 topics for a subject with no syllabus map", () => {
    render(<Shelf href="#x" subjects={[{ subject: "Chemistry SL", band: 4, topicsCovered: 3, topicsTotal: 0 }]} />);

    expect(within(row(/chemistry sl/i)).getByText("4 of 7")).toBeInTheDocument();
    expect(screen.queryByText(/\b0 of 0\b|\b\d+\/0\b/)).toBeNull();
    expect(screen.getAllByText(/topics not mapped yet|not mapped/i).length).toBeGreaterThan(0);
  });

  it("says 'not available yet' rather than 'not graded' when the tables are off", () => {
    render(<Shelf href="#x" unavailable subjects={[{ subject: "Physics HL", band: null }]} />);
    expect(within(row(/physics hl/i)).getByText("Not available yet")).toBeInTheDocument();
  });

  it("clamps a band to the IB scale", () => {
    render(<Shelf href="#x" subjects={[{ subject: "Physics HL", band: 9, topicsCovered: 1, topicsTotal: 2 }]} />);
    expect(within(row(/physics hl/i)).getByText("7 of 7")).toBeInTheDocument();
  });

  it("shows at most eight subjects", () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ subject: `Subject ${index + 1}`, band: null }));
    render(<Shelf href="#x" subjects={many} />);
    // One header row plus eight.
    expect(within(table()).getAllByRole("row")).toHaveLength(9);
  });

  it("says what a band is, and is not", () => {
    render(<Shelf href="#x" subjects={[{ subject: "Physics HL", band: 5, topicsCovered: 2, topicsTotal: 4 }]} />);
    expect(screen.getByText(/not a predicted grade/i)).toBeInTheDocument();
  });

  it("keeps a plain link to the detail, which a page can drop when the detail is right below", () => {
    const subjects = [{ subject: "Physics HL", band: 5, topicsCovered: 2, topicsTotal: 4 }];
    const { unmount } = render(<Shelf href="/student/schedule/#where-you-are" subjects={subjects} />);
    expect(screen.getByRole("link", { name: "See every subject" })).toHaveAttribute(
      "href",
      "/student/schedule/#where-you-are",
    );
    unmount();

    render(<Shelf href="#subject-detail" linkLabel={null} subjects={subjects} />);
    expect(screen.queryByRole("link", { name: "See every subject" })).toBeNull();
  });

  it("shortens long IB names for the spine, and only for the spine", () => {
    expect(shortSubject("Mathematics: Analysis and Approaches HL")).toBe("Maths AA HL");
    expect(shortSubject("English Language and Literature SL")).toBe("English Lang & Lit SL");
    expect(shortSubject("Theory of Knowledge")).toBe("TOK");
    expect(shortSubject("Physics HL")).toBe("Physics HL");
  });

  it("fills each spine to topics covered over topics mapped", () => {
    const { container } = render(
      <Shelf href="#x" subjects={[{ subject: "Physics HL", band: 6, topicsCovered: 14, topicsTotal: 20 }]} />,
    );
    const fill = container.querySelector<HTMLElement>(".st-grow");
    expect(fill?.style.height).toBe("70%");
  });

  it("makes each whole column one link, named in words, that opens the detail", () => {
    render(
      <Shelf
        href="/student/schedule/#where-you-are"
        subjects={[{ subject: "Mathematics: Analysis and Approaches HL", band: 5, topicsCovered: 14, topicsTotal: 19 }]}
      />,
    );
    const links = screen.getAllByRole("link", {
      name: "Mathematics: Analysis and Approaches HL: band 5 of 7, 14 of 19 topics covered",
    });
    // One in the spines, one in the phone's rows; CSS shows one of them.
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute("href", "/student/schedule/#where-you-are");
    // The tooltip is shown on focus as well as hover.
    expect(links[0]!.querySelector("[class*='group-focus-visible:block']")).not.toBeNull();
  });

  it("reads 'Band 5 · 14/19' on a phone's row", () => {
    render(<Shelf href="#x" subjects={[{ subject: "Physics HL", band: 5, topicsCovered: 14, topicsTotal: 19 }]} />);
    expect(screen.getByText("Band 5 · 14/19")).toBeInTheDocument();
  });
});

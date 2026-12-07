import { readFileSync } from "node:fs";
import path from "node:path";

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Ledger, LedgerEmpty, LedgerError, LedgerSkeleton, type LedgerColumn } from "../ledger";

type Row = { id: string; name: string; city: string; amount: number };

const ROWS: Row[] = [
  { id: "a", name: "Priya Menon", city: "Gurgaon", amount: 4800 },
  { id: "b", name: "Arjun Rao", city: "Mumbai", amount: 1200 },
  { id: "c", name: "Neha Shah", city: "Dubai", amount: 9900 },
];

const COLUMNS: Array<LedgerColumn<Row>> = [
  { key: "name", header: "Name", cell: (r) => r.name, sortable: true, primary: true },
  { key: "city", header: "City", cell: (r) => r.city, sortable: true },
  { key: "amount", header: "Amount", cell: (r) => r.amount, align: "right", sortable: true },
];

describe("Ledger", () => {
  it("renders a row per record with an accessible caption", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(screen.getByRole("table", { name: "Tutors" })).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(ROWS.length + 1); // + header
    expect(screen.getByText("Priya Menon")).toBeInTheDocument();
  });

  it("labels every cell so the mobile card layout can show its field name", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />);
    const cell = screen.getByText("Gurgaon");
    // The CSS card restack reads this via td::before { content: attr(data-label) }.
    expect(cell.getAttribute("data-label")).toBe("City");
  });

  it("shows the empty state instead of an empty table", () => {
    render(
      <Ledger
        caption="Tutors"
        columns={COLUMNS}
        rows={[]}
        empty={{ title: "No tutors match", detail: "Clear the city filter." }}
      />,
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText("No tutors match")).toBeInTheDocument();
    expect(screen.getByText("Clear the city filter.")).toBeInTheDocument();
  });

  it("shows an error state that names what broke", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} error="Database unreachable" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Database unreachable");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows a skeleton while loading, not a blank area", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} loading />);
    expect(screen.getByText("Loading table")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("marks sortable headers with aria-sort and reflects the active direction", () => {
    render(
      <Ledger
        caption="Tutors"
        columns={COLUMNS}
        rows={ROWS}
        basePath="/admin/tutors"
        query={{ sort: "-city" }}
        sort={{ key: "city", direction: "desc" }}
      />,
    );
    expect(screen.getByRole("columnheader", { name: /City/ })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "none");
  });

  it("renders sort headers as real links so a sorted view is shareable", () => {
    render(
      <Ledger
        caption="Tutors"
        columns={COLUMNS}
        rows={ROWS}
        basePath="/admin/tutors"
        query={{ q: "priya" }}
        sort={{ key: null, direction: "asc" }}
      />,
    );
    const link = within(screen.getByRole("columnheader", { name: /Name/ })).getByRole("link");
    expect(link).toHaveAttribute("href", "/admin/tutors?q=priya&sort=name");
  });

  it("does not render sort links without basePath and query", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("right-aligns numeric columns for vertical comparison", () => {
    render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(screen.getByText("4800").getAttribute("data-align")).toBe("right");
    expect(screen.getByText("Gurgaon").getAttribute("data-align")).toBeNull();
  });

  it("makes rows focusable and carries the row href for keyboard Enter", () => {
    render(
      <Ledger
        caption="Tutors"
        columns={COLUMNS}
        rows={ROWS}
        getRowKey={(r) => r.id}
        getRowHref={(r) => `/admin/tutors/${r.id}`}
      />,
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveAttribute("tabindex", "0");
    expect(rows[0]).toHaveAttribute("data-href", "/admin/tutors/a");
  });

  it("applies the spine state per row", () => {
    render(
      <Ledger
        caption="Tutors"
        columns={COLUMNS}
        rows={ROWS}
        getRowKey={(r) => r.id}
        getRowState={(r) => (r.amount > 5000 ? "attention" : "idle")}
      />,
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveAttribute("data-state", "idle");
    expect(rows[2]).toHaveAttribute("data-state", "attention");
  });

  it("freezes the first column automatically past four columns", () => {
    const many: Array<LedgerColumn<Row>> = [
      ...COLUMNS,
      { key: "x", header: "X", cell: () => "x" },
      { key: "y", header: "Y", cell: () => "y" },
    ];
    const { container, rerender } = render(<Ledger caption="T" columns={many} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(container.querySelector(".ac-ledger")?.getAttribute("data-freeze")).toBe("1");

    rerender(<Ledger caption="T" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(container.querySelector(".ac-ledger")?.getAttribute("data-freeze")).toBeNull();
  });

  describe("pager", () => {
    const paged = {
      caption: "Tutors",
      columns: COLUMNS,
      rows: ROWS,
      getRowKey: (r: Row) => r.id,
      basePath: "/admin/tutors",
      query: { q: "priya" },
      total: 412,
      pageState: { page: 5, pageSize: 50 },
    };

    it("states the range and marks the current page", () => {
      render(<Ledger {...paged} />);
      expect(screen.getByText("201–250 of 412")).toBeInTheDocument();
      expect(screen.getByRole("link", { current: "page" })).toHaveTextContent("5");
    });

    it("carries the search term through every page link", () => {
      render(<Ledger {...paged} />);
      const next = screen.getByRole("link", { name: "Next page" });
      expect(next).toHaveAttribute("href", "/admin/tutors?page=6&q=priya");
    });

    it("disables previous on the first page rather than linking nowhere", () => {
      render(<Ledger {...paged} pageState={{ page: 1, pageSize: 50 }} />);
      expect(screen.queryByRole("link", { name: "Previous page" })).not.toBeInTheDocument();
      expect(screen.getByLabelText("Previous page")).toHaveAttribute("aria-disabled", "true");
    });

    it("disables next on the last page", () => {
      render(<Ledger {...paged} pageState={{ page: 9, pageSize: 50 }} />);
      expect(screen.getByLabelText("Next page")).toHaveAttribute("aria-disabled", "true");
    });

    it("is absent when the caller gives no total", () => {
      render(<Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />);
      expect(screen.queryByRole("navigation", { name: "Pagination" })).not.toBeInTheDocument();
    });
  });
});

describe("Ledger sub-states", () => {
  it("LedgerEmpty names the next action", () => {
    render(<LedgerEmpty title="Nothing here" detail="Try widening the filter." />);
    expect(screen.getByText("Try widening the filter.")).toBeInTheDocument();
  });

  it("LedgerError is announced to assistive tech", () => {
    render(<LedgerError message="boom" />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("LedgerSkeleton announces itself as busy", () => {
    const { container } = render(<LedgerSkeleton columns={4} rows={3} />);
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    expect(container.querySelectorAll(".ac-ledger-skeleton-row")).toHaveLength(3);
  });
});

describe("column sizing", () => {
  /**
   * A dense table has to be told how wide its columns are.
   *
   * Under the default `table-layout: auto` the browser sizes columns by their
   * content, which on tutor signups produced an unusable page: a person chip
   * carrying a name over a headline claimed roughly 900px, the text columns
   * were squeezed until email addresses wrapped mid-word ("gian marc osab
   * batuc ci@g mail. com"), and the publish button — which had declared
   * `width: "7.5rem"` — was compressed to about ten pixels and rendered
   * "Unpublish" one LETTER per line. Under `auto`, a declared width is a hint
   * the browser may ignore, and it did.
   *
   * So the switch to `fixed` is opted into by DATA, not by a flag: it turns on
   * only when every column has been budgeted. A surface that has sized nothing
   * keeps the old behaviour, which is what stops this from reflowing pages
   * nobody has looked at.
   */
  const SIZED: Array<LedgerColumn<Row>> = [
    { key: "name", header: "Name", cell: (r) => r.name, width: "16rem", primary: true },
    { key: "city", header: "City", cell: (r) => r.city, width: "10rem" },
    { key: "amount", header: "Amount", cell: (r) => r.amount, width: "7.5rem", align: "right" },
  ];

  it("switches to fixed layout once every column is budgeted", () => {
    const { container } = render(
      <Ledger caption="Tutors" columns={SIZED} rows={ROWS} getRowKey={(r) => r.id} />,
    );

    expect(container.querySelector(".ac-ledger")).toHaveAttribute("data-fixed", "1");

    // The colgroup is what the browser sizes from under `fixed`; widths on the
    // `th` alone were what the old layout was free to ignore.
    const cols = container.querySelectorAll("colgroup col");
    expect(cols).toHaveLength(SIZED.length);
    expect(cols[0]).toHaveStyle({ width: "16rem" });
    expect(cols[2]).toHaveStyle({ width: "7.5rem" });
  });

  it("leaves a surface that has budgeted nothing exactly as it was", () => {
    const { container } = render(
      <Ledger caption="Tutors" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} />,
    );

    expect(container.querySelector(".ac-ledger")).not.toHaveAttribute("data-fixed");
    expect(container.querySelector("colgroup")).toBeNull();
  });

  it("does not switch on a surface that budgeted only some columns", () => {
    // Half a budget is worse than none: `fixed` would hand the unsized columns
    // whatever is left, which is how a column ends up at zero width.
    const partial: Array<LedgerColumn<Row>> = [
      { key: "name", header: "Name", cell: (r) => r.name, width: "16rem" },
      { key: "city", header: "City", cell: (r) => r.city },
      { key: "amount", header: "Amount", cell: (r) => r.amount, width: "7.5rem" },
    ];
    const { container } = render(
      <Ledger caption="Tutors" columns={partial} rows={ROWS} getRowKey={(r) => r.id} />,
    );

    expect(container.querySelector(".ac-ledger")).not.toHaveAttribute("data-fixed");
  });

  it("gives the checkbox column its own track so it cannot steal from the first", () => {
    const { container } = render(
      <Ledger
        caption="Tutors"
        columns={SIZED}
        rows={ROWS}
        getRowKey={(r) => r.id}
        selectable
        getRowLabel={(r) => r.name}
      />,
    );

    const cols = container.querySelectorAll("colgroup col");
    expect(cols).toHaveLength(SIZED.length + 1);
    expect(cols[0]).toHaveStyle({ width: "2.75rem" });
  });
});

describe("the phone card layout", () => {
  /**
   * jsdom lays nothing out, so the layout half is asserted on the CSS the
   * browser reads. Measured at 360px before the fix: the attendance queue drew
   * each card 1376px wide, clipped, with every marker control at 713..1377px,
   * because the desktop-only `data-fixed` rules outranked the restack's
   * `width: 100%`.
   */
  const CSS = readFileSync(path.join(__dirname, "..", "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  /** The `@media` blocks open at offset `at` of the stylesheet. */
  function mediaAt(at: number): string[] {
    const open: string[] = [];
    let start = 0;
    for (let index = 0; index < at; index += 1) {
      const char = CSS[index];
      if (char === "{") open.push(CSS.slice(start, index).trim());
      if (char === "}") open.pop();
      if (char === "{" || char === "}" || char === ";") start = index + 1;
    }
    return open.filter((prelude) => prelude.startsWith("@media"));
  }

  it("keeps the fixed-column budget on desktop, where the table has columns", () => {
    const selector = '.ac-ledger[data-fixed="1"]';
    const uses: number[] = [];
    for (let at = CSS.indexOf(selector); at >= 0; at = CSS.indexOf(selector, at + 1)) uses.push(at);

    expect(uses.length).toBeGreaterThan(0);
    for (const at of uses) {
      expect(mediaAt(at)).toContain("@media (min-width: 768px)");
    }
  });

  it("stacks a column of controls under its label, and no other column", () => {
    const columns: Array<LedgerColumn<Row>> = [
      { key: "name", header: "Name", cell: (r) => r.name, primary: true },
      { key: "city", header: "City", cell: (r) => r.city },
      {
        key: "act",
        header: "Act",
        cell: (r) => <button type="button">Mark {r.name}</button>,
        stackOnMobile: true,
      },
    ];
    render(<Ledger caption="Tutors" columns={columns} rows={ROWS} getRowKey={(r) => r.id} />);

    expect(screen.getByRole("button", { name: "Mark Priya Menon" }).closest("td")).toHaveAttribute(
      "data-stack-mobile",
      "1",
    );
    expect(screen.getByText("Gurgaon")).not.toHaveAttribute("data-stack-mobile");

    // The attribute is only worth emitting if the card layout acts on it.
    const rule = CSS.search(/\[data-stack-mobile="1"\]\s*\{/);
    expect(rule).toBeGreaterThan(0);
    expect(mediaAt(rule)).toContain("@media (max-width: 767px)");
    expect(CSS.slice(rule, CSS.indexOf("}", rule))).toMatch(/flex-direction:\s*column/);
  });
});

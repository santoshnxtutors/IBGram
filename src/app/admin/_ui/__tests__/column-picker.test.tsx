import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The picker's whole contract is the URL it navigates to, so the router is the
 * only thing worth stubbing: every assertion below reads the `push` argument.
 *
 * `vi.hoisted` because `vi.mock` factories are lifted above the imports, and a
 * spy declared normally would not exist yet when the factory runs.
 */
const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { ColumnPicker, ColumnPickerButton, type PickerColumn } from "../ColumnPicker";

const COLUMNS: PickerColumn[] = [
  { key: "name", header: "Name", primary: true },
  { key: "email", header: "Email" },
  { key: "status", header: "Status" },
  { key: "createdAt", header: "Received" },
];

const noop = () => {};

function open(selected: string[], query: Record<string, string> = {}) {
  return render(
    <ColumnPicker
      open
      onClose={noop}
      columns={COLUMNS}
      selected={selected}
      basePath="/admin/leads"
      query={query}
    />,
  );
}

/** Each column's checkbox is named by its header; the lock note sits outside the label. */
const box = (header: string) => screen.getByRole("checkbox", { name: header });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const applied = () => {
  press("Apply");
  return push.mock.calls.at(-1)?.[0] as string | undefined;
};

beforeEach(() => push.mockClear());

describe("ColumnPicker", () => {
  it("lists every column the surface declares", () => {
    open([]);

    expect(screen.getByRole("dialog", { name: "Columns" })).toHaveAttribute("aria-modal", "true");
    expect(screen.getAllByRole("checkbox")).toHaveLength(COLUMNS.length);
    // An empty ?cols= is the surface default, which is every column.
    for (const column of COLUMNS) expect(box(column.header)).toBeChecked();
    expect(screen.getByText("4 of 4 shown. The order here is the order in the table.")).toBeInTheDocument();
  });

  it("locks the primary column on, with the reason next to it", () => {
    open([]);

    const primary = box("Name");
    expect(primary).toBeChecked();
    expect(primary).toBeDisabled();
    expect(box("Email")).toBeEnabled();

    // Disabled is not self-explanatory, so the checkbox is described by the note.
    const noteId = primary.getAttribute("aria-describedby");
    expect(noteId).toBeTruthy();
    expect(document.getElementById(noteId!)?.textContent).toMatch(/Always shown/);
  });

  it("writes the remaining columns to ?cols= and keeps the other params", () => {
    open([], { q: "priya", page: "3" });

    fireEvent.click(box("Email"));

    // URLSearchParams percent-encodes the separator; parseColumns reads the
    // decoded value Next hands the page, so the round trip still agrees.
    // `page` is gone: hiding a column can hide the one the table is sorted by.
    expect(applied()).toBe("/admin/leads?cols=name%2Cstatus%2CcreatedAt&q=priya");
  });

  it("hides everything but the primary column when every other box is cleared", () => {
    open([]);

    for (const header of ["Email", "Status", "Received"]) fireEvent.click(box(header));

    expect(box("Name")).toBeChecked();
    expect(screen.getByText(/^1 of 4 shown/)).toBeInTheDocument();
    expect(applied()).toBe("/admin/leads?cols=name");
  });

  it("keeps the primary column on even when the stored list omits it", () => {
    // A ?cols= hand-edited, or saved before the surface gained a primary
    // column. The row would otherwise have no accessible name at all.
    open(["email", "status"]);

    expect(box("Name")).toBeChecked();
    expect(box("Received")).not.toBeChecked();
    // It joins the visible group, after the columns the URL did ask for.
    expect(applied()).toBe("/admin/leads?cols=email%2Cstatus%2Cname");
  });

  it("reorders with Move up and Move down", () => {
    open(["name", "email", "status", "createdAt"]);

    press("Move Status up");
    expect(applied()).toBe("/admin/leads?cols=name%2Cstatus%2Cemail%2CcreatedAt");

    press("Move Name down");
    expect(applied()).toBe("/admin/leads?cols=status%2Cname%2Cemail%2CcreatedAt");
  });

  it("refuses to move the first row up, without taking focus off the button", () => {
    open(["name", "email", "status", "createdAt"]);

    const up = screen.getByRole("button", { name: "Move Name up" });
    // aria-disabled rather than disabled: a disabled element cannot hold focus,
    // which would strand a keyboard user part way through a reorder.
    expect(up).toHaveAttribute("aria-disabled", "true");
    expect(up).toBeEnabled();

    up.focus();
    fireEvent.click(up);
    expect(document.activeElement).toBe(up);

    // Untouched, and untouched means the declared default — so no param at all.
    expect(applied()).toBe("/admin/leads");
  });

  it("clears ?cols= on reset instead of writing the default list out", () => {
    open(["name", "email"], { cols: "name,email", page: "2", q: "priya" });

    press("Reset to default");

    // No cols: the view goes on following the surface's defaults as they change.
    expect(push).toHaveBeenCalledWith("/admin/leads?q=priya");
  });

  it("has nothing to reset when the URL carries no columns", () => {
    open([]);
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeDisabled();
  });

  it("stays shut until it is opened", () => {
    render(
      <ColumnPicker
        open={false}
        onClose={noop}
        columns={COLUMNS}
        selected={[]}
        basePath="/admin/leads"
        query={{}}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("ColumnPickerButton", () => {
  it("carries the shown/total count and opens the panel", () => {
    render(<ColumnPickerButton columns={COLUMNS} selected={["name", "email"]} basePath="/admin/leads" query={{}} />);

    const trigger = screen.getByRole("button", { name: "Columns 2/4" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Columns" })).toBeInTheDocument();
  });

  it("counts the surface default as every column", () => {
    render(<ColumnPickerButton columns={COLUMNS} selected={[]} basePath="/admin/leads" query={{}} />);
    expect(screen.getByRole("button", { name: "Columns 4/4" })).toBeInTheDocument();
  });
});

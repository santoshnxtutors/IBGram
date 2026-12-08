import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The bulk bar (gaps 16, 17): macros run from it — including on every matching
 * row, behind the same count-then-run confirm — a macro run undoes through the
 * macro undo, and a run in flight shows how far it has got.
 */

const actions = vi.hoisted(() => ({
  previewBulkAction: vi.fn(),
  runBulkAction: vi.fn(),
  undoBulkAction: vi.fn(),
  previewMacroBulkAction: vi.fn(),
  runMacroBulkAction: vi.fn(),
  undoMacroBulkAction: vi.fn(),
}));

vi.mock("../../_lib/bulk-actions", () => ({
  previewBulkAction: actions.previewBulkAction,
  runBulkAction: actions.runBulkAction,
  undoBulkAction: actions.undoBulkAction,
}));
vi.mock("../../_lib/macro-bulk-actions", () => ({
  previewMacroBulkAction: actions.previewMacroBulkAction,
  runMacroBulkAction: actions.runMacroBulkAction,
  undoMacroBulkAction: actions.undoMacroBulkAction,
}));

import { BulkBar } from "../BulkBar";

const MACRO = { id: "macro-1", name: "Close as spam", description: ["Set Status to Spam", 'Add a note: "spam"'] };
const REASON = "Clearing the spam wave from Monday";
const ANCHOR = "2026-12-08T10:00:00.000Z";

const report = (overrides: Record<string, unknown> = {}) => ({
  operationId: "op-1",
  surface: "leads",
  action: "macro.run:Close as spam",
  actionLabel: 'Run "Close as spam"',
  valueLabel: "Close as spam",
  totalRows: 12,
  succeeded: 11,
  failed: 1,
  status: "done",
  undoable: true,
  undoNote: "You can undo this until 15 Dec 2026, 3:30 pm (7 days).",
  failures: [{ entityId: "lead-9", error: "This record no longer exists." }],
  moreFailures: 0,
  ...overrides,
});

function renderBar(props: Partial<Parameters<typeof BulkBar>[0]> = {}) {
  return render(
    <BulkBar
      selection={{ mode: "matching", excluded: [], estimated: 12 }}
      totalMatching={12}
      filters="status:is:new"
      actions={[{ action: "lead.status", label: "Close", value: "closed", valueLabel: "Closed" }]}
      macros={[MACRO]}
      onSelectAllMatching={() => {}}
      onClear={() => {}}
      {...props}
    />,
  );
}

async function confirmWithReason(label: RegExp | string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
  fetchMock = vi.fn(async (url: string) => {
    if (!String(url).includes("action=")) return Response.json({ now: ANCHOR, operation: null });
    return Response.json({ now: ANCHOR, operation: { id: "op-1", totalRows: 12, succeeded: 5, failed: 1, status: "running" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BulkBar macros", () => {
  it("runs a macro on every matching row: count first, then run, with a live meter", async () => {
    actions.previewMacroBulkAction.mockResolvedValue({
      ok: true,
      affected: 12,
      describedFilters: ["Status is New"],
      actionLabel: 'Run "Close as spam"',
      valueLabel: "Close as spam",
    });
    let finish: (value: unknown) => void = () => {};
    actions.runMacroBulkAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));

    renderBar();
    fireEvent.click(screen.getByText("Run an action"));
    fireEvent.click(screen.getByRole("button", { name: /Run Close as spam/ }));

    await confirmWithReason("Count the rows");
    expect(actions.previewMacroBulkAction).toHaveBeenCalledWith({
      macroId: "macro-1",
      selection: { mode: "matching", excluded: [], estimated: 12 },
      filters: "status:is:new",
      reason: REASON,
    });
    expect(actions.previewBulkAction).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent('This will run "Close as spam" on 12 rows: Set Status to Spam');

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes — change 12 rows" }));
    });
    expect(actions.runMacroBulkAction).toHaveBeenCalledTimes(1);

    // The poll asks for this person's run of this macro since the server's anchor.
    await waitFor(() => expect(screen.getByText(/6 of 12 done — 1 failed so far/)).toBeInTheDocument(), {
      timeout: 3000,
    });
    const polled = fetchMock.mock.calls.map(([url]) => String(url)).find((url) => url.includes("action="));
    const params = new URL(polled ?? "", "http://localhost").searchParams;
    expect(params.get("action")).toBe("macro.run:Close as spam");
    expect(params.get("since")).toBe(ANCHOR);
    expect(screen.getByRole("progressbar", { name: "Rows processed" })).toHaveAttribute("value", "6");

    await act(async () => finish({ ok: true, report: report() }));
    expect(screen.getByText(/ran on/)).toHaveTextContent("“Close as spam” ran on 11 of 12 rows — 1 failed.");
    expect(screen.getByText("This record no longer exists.")).toBeInTheDocument();
  });

  it("undoes a macro run through the macro undo", async () => {
    actions.previewMacroBulkAction.mockResolvedValue({ ok: true, affected: 12, describedFilters: [], actionLabel: "", valueLabel: "" });
    actions.runMacroBulkAction.mockResolvedValue({ ok: true, report: report() });
    actions.undoMacroBulkAction.mockResolvedValue({
      ok: true,
      restored: 11,
      failed: 0,
      complete: true,
      failures: [],
      moreFailures: 0,
    });

    renderBar();
    fireEvent.click(screen.getByText("Run an action"));
    fireEvent.click(screen.getByRole("button", { name: /Run Close as spam/ }));
    await confirmWithReason("Count the rows");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes — change 12 rows" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await confirmWithReason("Undo it");

    expect(actions.undoMacroBulkAction).toHaveBeenCalledWith({ operationId: "op-1", reason: REASON });
    expect(actions.undoBulkAction).not.toHaveBeenCalled();
    expect(screen.getByText(/11 rows put back/)).toBeInTheDocument();
  });

  it("still sends a registry action through the bulk actions", async () => {
    actions.previewBulkAction.mockResolvedValue({ ok: false, error: "You do not have the capability for this action." });
    renderBar();
    fireEvent.click(screen.getByText("Run an action"));
    fireEvent.click(screen.getByRole("button", { name: /Close → Closed/ }));
    await confirmWithReason("Count the rows");

    expect(actions.previewBulkAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "lead.status", value: "closed" }),
    );
    expect(actions.previewMacroBulkAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("You do not have the capability for this action.");
  });

  it("acts on the one record open in the inspector (gap 15)", async () => {
    actions.previewBulkAction.mockResolvedValue({ ok: false, error: "That lead is outside your territory." });
    renderBar({ record: true, selection: { mode: "ids", ids: ["lead-7"] }, totalMatching: 1, filters: null });

    expect(screen.getByRole("group", { name: "Actions on this record" })).toBeInTheDocument();
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Run an action"));
    fireEvent.click(screen.getByRole("button", { name: /Close → Closed/ }));
    await confirmWithReason("Count the rows");
    expect(actions.previewBulkAction).toHaveBeenCalledWith(
      expect.objectContaining({ selection: { mode: "ids", ids: ["lead-7"] } }),
    );
  });

  it("offers the menu for macros alone, and says so when there is nothing at all", () => {
    const { unmount } = renderBar({ actions: [] });
    expect(screen.getByText("Run an action")).toBeInTheDocument();
    unmount();

    renderBar({ actions: [], macros: [] });
    expect(screen.getByText("You cannot change these rows in bulk.")).toBeInTheDocument();
  });
});

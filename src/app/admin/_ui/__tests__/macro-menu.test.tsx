import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The toolbar macro menu (gap 16): it sends "all matching" to the bulk bar —
 * which now really runs macros — and a finished run can be undone, as its
 * confirm promises.
 */

const mocks = vi.hoisted(() => ({
  selection: { mode: "ids", ids: ["lead-1", "lead-2"] } as Record<string, unknown>,
  clear: vi.fn(),
  refresh: vi.fn(),
  runMacroAction: vi.fn(),
  undoMacroBulkAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("../LedgerSelection", () => ({
  useLedgerSelection: () => ({ selection: mocks.selection, clear: mocks.clear }),
}));
vi.mock("../../_lib/macro-actions", () => ({ runMacroAction: mocks.runMacroAction }));
vi.mock("../../_lib/macro-bulk-actions", () => ({ undoMacroBulkAction: mocks.undoMacroBulkAction }));

import { MacroMenu } from "../MacroMenu";

const MACROS = [{ id: "macro-1", name: "Close as spam", description: ["Set Status to Spam"] }];
const REASON = "Clearing the spam wave from Monday";

async function confirm(label: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
}

beforeEach(() => {
  mocks.selection = { mode: "ids", ids: ["lead-1", "lead-2"] };
  for (const fn of [mocks.clear, mocks.refresh, mocks.runMacroAction, mocks.undoMacroBulkAction]) fn.mockReset();
});

describe("MacroMenu", () => {
  it("runs on the ticked rows and offers to undo the run", async () => {
    mocks.runMacroAction.mockResolvedValue({ ok: true, message: '"Close as spam" ran on 2 of 2 rows.', operationId: "op-1" });
    mocks.undoMacroBulkAction.mockResolvedValue({
      ok: true,
      restored: 2,
      failed: 0,
      complete: true,
      failures: [],
      moreFailures: 0,
    });

    render(<MacroMenu surface="leads" entityType="ContactLead" macros={MACROS} />);
    fireEvent.click(screen.getByRole("button", { name: /Macro/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Close as spam/ }));
    await confirm("Run macro");

    const sent = mocks.runMacroAction.mock.calls[0]?.[0] as FormData;
    expect(JSON.parse(String(sent.get("targets")))).toEqual([
      { entityType: "ContactLead", entityId: "lead-1" },
      { entityType: "ContactLead", entityId: "lead-2" },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("ran on 2 of 2 rows");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await confirm("Undo it");

    expect(mocks.undoMacroBulkAction).toHaveBeenCalledWith({ operationId: "op-1", reason: REASON });
    expect(screen.getByRole("status")).toHaveTextContent("Put 2 rows back.");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("sends a select-all-matching selection to the bulk bar", () => {
    mocks.selection = { mode: "matching", excluded: [], estimated: 400 };
    render(<MacroMenu surface="leads" entityType="ContactLead" macros={MACROS} />);
    fireEvent.click(screen.getByRole("button", { name: /Macro/ }));

    expect(screen.getByText(/from the bulk bar, which previews the count first/)).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Close as spam/ })).toBeDisabled();
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CrudToast, useCrudForm } from "../CmsCrudShell";

/** A CMS delete asks for its reason in the shared dialog and sends it. */

const router = { refresh: vi.fn() } as unknown as Parameters<typeof useCrudForm>[1];

function Harness() {
  const { toast, remove } = useCrudForm("/admin/api/faqs", router);
  return (
    <>
      <CrudToast toast={toast} />
      <button type="button" onClick={() => remove("faq-1", "Fees")}>
        remove
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useCrudForm delete", () => {
  it("opens the reason dialog, keeps it open on a refusal, and closes once deleted", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "This is live on the site." }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    render(<Harness />);

    fireEvent.click(screen.getByText("remove"));
    expect(screen.getByRole("dialog").textContent).toContain('Delete "Fees"?');
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Duplicate of another one" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("This is live on the site.");
    expect(fetch.mock.calls[0]![0]).toBe("/admin/api/faqs/faq-1");
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ reason: "Duplicate of another one" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Deleted")).toBeTruthy();
  });
});

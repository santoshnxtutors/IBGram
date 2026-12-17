import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type ImportPdf, PdfImport } from "../PdfImport";

/**
 * The PDF box's own steps. The board's side of an import (drawing, sending,
 * placing pages) is board-pdf.test.tsx's.
 */

vi.mock("../pdf-pages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pdf-pages")>()),
  countPdfPages: async () => 3,
}));

afterEach(() => vi.restoreAllMocks());

/** Up to the point where the pages are going on, with the import's answer held back. */
async function adding() {
  let finish: (said: string) => void = () => undefined;
  const onImport = vi.fn<ImportPdf>(() => new Promise<string>((done) => (finish = done)));
  render(<PdfImport onImport={onImport} />);
  fireEvent.change(screen.getByLabelText("Choose a PDF"), {
    target: { files: [new File(["%PDF-1.7"], "Paper 2.pdf", { type: "application/pdf" })] },
  });
  await screen.findByText("3 pages");
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  return { cancel: screen.getByRole("button", { name: "Cancel" }), finish: (said: string) => finish(said) };
}

describe("Cancel while the last page goes on", () => {
  it("leaves the finished import's answer, never a 'Stopping…' that nothing ends", async () => {
    const { cancel, finish } = await adding();

    // The import resolves, and Cancel is pressed before React has drawn its answer.
    finish("Added 3 pages from Paper 2.pdf.");
    for (let i = 0; i < 5; i++) await Promise.resolve();
    fireEvent.click(cancel);

    expect(await screen.findByText("Added 3 pages from Paper 2.pdf.")).toHaveAttribute("role", "status");
    await act(async () => new Promise((go) => setTimeout(go, 20)));
    expect(screen.queryByText("Stopping…")).toBeNull();
    expect(screen.getByText("Added 3 pages from Paper 2.pdf.")).toBeInTheDocument();
  });

  it("still says it is stopping when pressed while pages are going on", async () => {
    const { cancel } = await adding();

    fireEvent.click(cancel);

    expect(screen.getByRole("status")).toHaveTextContent("Stopping…");
    expect(cancel).toBeDisabled();
  });
});

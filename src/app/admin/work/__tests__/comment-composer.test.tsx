import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * Posting a comment or proof from a row on "My work today".
 *
 * It goes to the route, not a server action (proof photos outgrow the 1 MB
 * action limit), and the page is refreshed only once it is saved, so the
 * thread the operator sees is the one in the database.
 */

const h = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("../../_lib/work-actions", () => ({
  answerProblemAction: vi.fn(),
  bulkOutcomeAction: vi.fn(),
  createWorkItemAction: vi.fn(),
  handOverWorkAction: vi.fn(),
  moveAllWorkAction: vi.fn(),
  needHelpAction: vi.fn(),
  returnDueWorkAction: vi.fn(),
  setMyRoutingAction: vi.fn(),
  setNotesAction: vi.fn(),
  setOutcomeAction: vi.fn(),
  undoOutcomeAction: vi.fn(),
}));

const { WorkRowActions } = await import("../WorkControls");

const fetchMock = vi.fn();

function row(comments: React.ReactNode | null = <p>No comments yet.</p>) {
  return render(
    <WorkRowActions id="w-1" status="open" needsHelp={false} undoable={false} notes={null} assignees={[]} comments={comments} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, message: "Proof attached." })));
  vi.stubGlobal("fetch", fetchMock);
});

describe("the comment composer", () => {
  it("posts the comment and its proof to the route, then refreshes the thread", async () => {
    row();
    fireEvent.click(screen.getByRole("button", { name: "Comment or proof" }));
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Paid in cash, receipt attached" } });
    const file = new File(["%PDF"], "receipt.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Proof \(photo or PDF/), { target: { files: [file] } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post" }));
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/admin/api/work/comments/");
    expect(init.method).toBe("POST");
    const body = init.body as FormData;
    expect(body.get("workItemId")).toBe("w-1");
    expect(body.get("body")).toBe("Paid in cash, receipt attached");
    expect((body.get("file") as File).name).toBe("receipt.pdf");
    expect(screen.getByText("Proof attached.")).toBeTruthy();
    expect(h.refresh).toHaveBeenCalled();
    expect((screen.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("");
  });

  it("keeps what was typed and says why when the route refuses", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "Keep the file under 10 MB." }), { status: 413 }),
    );
    row();
    fireEvent.click(screen.getByRole("button", { name: "Comment or proof" }));
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "See attached" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post" }));
    });

    expect(screen.getByText("Keep the file under 10 MB.")).toBeTruthy();
    expect((screen.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("See attached");
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("offers no comment control where there is nowhere to keep one", () => {
    row(null);
    expect(screen.queryByRole("button", { name: "Comment or proof" })).toBeNull();
  });
});

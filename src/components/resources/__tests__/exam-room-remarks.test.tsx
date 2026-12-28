import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { bankQuestion } from "./suite-fixtures";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a> }));
const actions = vi.hoisted(() => ({ submitMockAction: vi.fn(), remarkAction: vi.fn(), saveMockAction: vi.fn(async () => ({ ok: true })), startMockAction: vi.fn(), checkSuiteQuestionAction: vi.fn(), revealSuitePartAction: vi.fn(), saveItemAction: vi.fn(), removeItemAction: vi.fn(), reviewItemAction: vi.fn(), listQuestionsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/student/resources/suite-actions", () => actions);
vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ saveTicksAction: vi.fn(), reportMistakeAction: vi.fn() }));
const { ExamRoom } = await import("../suite/ExamRoom");

beforeAll(() => {
  window.scrollTo = () => undefined;
});
afterEach(cleanup);

it("keeps remarks out of the paper, and asks for them under each question once it is handed in", async () => {
  const at = "2026-12-20T10:00:00.000Z";
  const q = bankQuestion("p1", { mode: "paper" });
  const part = { ...q.parts[0], max: 2, got: 0, given: "1", correct: false, note: null, solutionHtml: "", expectedHtml: null, scheme: [], claimable: [] };
  actions.submitMockAction.mockResolvedValue({ ok: true, attemptId: "a", score: 0, max: 2, byCriterion: { A: { got: 0, max: 2 } }, results: [{ id: "p1", code: "p1", got: 0, max: 2, parts: [part] }] });
  actions.remarkAction.mockResolvedValue({ ok: true, item: { ref: "p1", topic: null, title: "Mock", detail: "Mock exam", feel: "struggling", whys: ["slow"], note: null, highlights: [], at }, saved: null });
  render(
    <ExamRoom
      slug="m"
      mockKey="mock-1"
      title="Mock 1"
      minutes={60}
      candidate="C"
      code="X"
      backHref="/b"
      subject="Mathematics"
      programme="MYP"
      remarks={[{ ref: "p1", topic: null, title: "Question", detail: "Mock exam", feel: "struggling", whys: [], note: null, highlights: [], at }]}
      resume={{ id: "s", endsAt: new Date(Date.now() + 3_600_000).toISOString(), now: new Date().toISOString(), answers: {}, flags: [], questions: [q] }}
    />,
  );
  expect(screen.queryByText("How is this one?")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Review and hand in/ }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Hand in my paper/ }));
  });
  const strip = within(screen.getByRole("article"));
  // The remark from the last sitting is still there; lost marks open the reasons.
  expect(strip.getByRole("button", { name: "Struggling" })).toHaveAttribute("aria-pressed", "true");
  expect(strip.getByText("What happened? Tick any:")).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(strip.getByLabelText("Took too long"));
  });
  expect(actions.remarkAction).toHaveBeenCalledWith("m", "p1", { feel: "struggling", whys: ["slow"], note: null, highlights: [] });
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bankQuestion } from "./suite-fixtures";

vi.mock("@/app/(dashboard)/student/resources/actions", () => ({ reportMistakeAction: vi.fn() }));
const { QuestionCard } = await import("../QuestionCard");

/** The maths keys sit above Check: closing them in the middle of a press moved the button away, and the press was lost. */

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const settle = () => act(() => vi.runAllTimers());
const keys = () => screen.queryByRole("group", { name: /keys|maths/i }) ?? screen.queryByRole("toolbar");

it("keeps the maths keys open until the press is over, then closes them", () => {
  render(<QuestionCard q={bankQuestion("q1")} number={1} answers={{ a: "5" }} onAnswer={() => {}} result={null} onCheck={() => {}} />);
  const field = screen.getByLabelText(/^Answer to question 1/);
  const check = screen.getByRole("button", { name: "Check" });
  fireEvent.focus(field);
  expect(keys()).not.toBeNull();
  fireEvent.pointerDown(check);
  fireEvent.blur(field, { relatedTarget: check });
  settle();
  expect(keys()).not.toBeNull();
  fireEvent.pointerUp(check);
  settle();
  expect(keys()).toBeNull();
});

it("closes them at once when the field is left by keyboard, and never after coming back to it", () => {
  render(<QuestionCard q={bankQuestion("q1")} number={1} answers={{ a: "5" }} onAnswer={() => {}} result={null} onCheck={() => {}} />);
  const field = screen.getByLabelText(/^Answer to question 1/);
  fireEvent.focus(field);
  fireEvent.blur(field);
  fireEvent.focus(field);
  settle();
  expect(keys()).not.toBeNull();
  fireEvent.blur(field);
  settle();
  expect(keys()).toBeNull();
});

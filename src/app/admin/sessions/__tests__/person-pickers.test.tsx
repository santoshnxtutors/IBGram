import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Book a class" picks its tutor from a searchable list, not a native select
 * of a hundred-plus names. The picker posts a hidden input, which `required`
 * cannot guard, so the form refuses an empty tutor itself.
 */

const create = vi.hoisted(() => vi.fn());

vi.mock("@/app/admin/_lib/session-actions", () => ({
  cancelSessionAction: vi.fn(),
  quoteCancellationAction: vi.fn(),
  createSessionAction: create,
  markAttendanceAction: vi.fn(),
  planPackageScheduleAction: vi.fn(),
  rescheduleSessionAction: vi.fn(),
  schedulePackageAction: vi.fn(),
}));

const { SessionCreateForm } = await import("../SessionControls");

const tutors = [
  { id: "t-1", name: "Asha Rao" },
  { id: "t-2", name: "Vikram Iyer" },
];

beforeEach(() => {
  create.mockReset();
  create.mockResolvedValue({ ok: true, message: "Booked." });
  render(<SessionCreateForm tutors={tutors} students={[]} defaultZone="Asia/Kolkata" />);
  fireEvent.click(screen.getByRole("button", { name: "Book a class" }));
});

const submit = () =>
  act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Book" }).closest("form")!);
  });

describe("booking a class", () => {
  it("refuses an empty tutor without calling the server", async () => {
    await submit();
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Pick a tutor.");
  });

  it("posts the tutor picked from the searchable list", async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tutor" }));
    fireEvent.change(screen.getByPlaceholderText("Search 2 tutors by name"), { target: { value: "vik" } });
    fireEvent.click(screen.getByRole("option", { name: "Vikram Iyer" }));
    await submit();
    expect(create).toHaveBeenCalledTimes(1);
    expect((create.mock.calls[0]![0] as FormData).get("tutorId")).toBe("t-2");
    // "No student yet" is the default, posted as an empty id.
    expect((create.mock.calls[0]![0] as FormData).get("studentId")).toBe("");
  });
});

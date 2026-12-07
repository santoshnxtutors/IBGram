import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { AvailabilityBoard } from "../../_lib/t3-data";

/**
 * The one-day changes section, rendered.
 *
 * The save, the loader and `windowsOn` are tested in `_lib/__tests__`; this
 * asks whether a tutor can reach any of it. The form is the only way a change
 * gets written, the list is the only way one gets removed, and an environment
 * without the table must say so in place of a form that can only fail.
 *
 * The server actions are mocked: they import `prisma`, and nothing here
 * submits. The point is what renders.
 */
vi.mock("../../_lib/exception-actions", () => ({
  saveAvailabilityExceptionAction: vi.fn(),
  removeAvailabilityExceptionAction: vi.fn(),
}));
vi.mock("../../_lib/t3-actions", () => ({
  liftTimeOffAction: vi.fn(),
  retireAvailabilitySlotAction: vi.fn(),
  saveAvailabilitySlotAction: vi.fn(),
  saveTimeOffAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { AvailabilityEditor } = await import("../AvailabilityEditor");

const board = (over: Partial<AvailabilityBoard> = {}): AvailabilityBoard => ({
  zone: "Asia/Kolkata",
  slots: [],
  timeOff: [],
  changes: [],
  preview: [],
  ...over,
});

afterEach(cleanup);

describe("AvailabilityEditor — changes to one day", () => {
  it("lists a saved change in words, with a way to remove it", () => {
    render(
      <AvailabilityEditor
        board={board({
          changes: [{ id: "chg-1", date: "2099-03-06", kind: "open", startTime: "09:00", endTime: "11:00", timezone: "Asia/Kolkata", note: "Mock exam week" }],
        })}
      />,
    );

    expect(screen.getByText(/Teaching 09:00–11:00 instead of your usual hours/)).toBeTruthy();
    expect(screen.getByText(/Mock exam week/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Remove/ })).toHaveLength(1);
  });

  it("opens a dated form whose times stop being required for a closed day", () => {
    render(<AvailabilityEditor board={board()} />);

    fireEvent.click(screen.getByRole("button", { name: /Change a day/ }));
    expect((screen.getByLabelText("Date") as HTMLInputElement).type).toBe("date");
    expect((screen.getByLabelText("From") as HTMLInputElement).required).toBe(true);

    // A whole closed day has no times, so a required clock would refuse it.
    fireEvent.change(screen.getByLabelText("That day"), { target: { value: "closed" } });
    expect((screen.getByLabelText("From (optional)") as HTMLInputElement).required).toBe(false);
  });

  it("says the feature is off where the table is missing, instead of offering a form", () => {
    render(<AvailabilityEditor board={board({ changes: null })} />);

    expect(screen.getByText(/Changing a single day is not switched on yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Change a day/ })).toBeNull();
  });
});

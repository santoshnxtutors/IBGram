import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * "Schedule a class" between two countries, rendered: an India tutor booking a
 * student in New York sees the class on both clocks before booking, can type
 * the time on the student's clock, and sends both zones to the server.
 */
const action = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, message: "Booked." })));
vi.mock("../../_lib/t3-actions", () => ({ scheduleClassAction: action }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { ScheduleClass } = await import("../ScheduleClass");

afterEach(cleanup);

const open = (zone: string | null) =>
  render(
    <ScheduleClass
      students={[{ id: "u-1", name: "Jeston", subject: "Biology", left: 8, zone }]}
      zone="Asia/Kolkata"
      defaultDate="2027-01-11"
      initialStudentId="u-1"
      defaultOpen
    />,
  );

describe("booking a student in another country", () => {
  it("shows the class on the tutor's clock and the student's", () => {
    open("America/New_York");
    // 17:00 in Kolkata is 06:30 in New York in January.
    expect(screen.getByText("Mon 11 Jan, 17:00")).toBeTruthy();
    expect(screen.getByText("Mon 11 Jan, 06:30")).toBeTruthy();
  });

  it("takes the time on the student's clock, and sends both zones", async () => {
    open("America/New_York");
    fireEvent.change(screen.getByLabelText("Type the time in"), { target: { value: "student" } });

    // 17:00 in New York is 03:30 the next morning in Kolkata.
    expect(screen.getByText("Tue 12 Jan, 03:30")).toBeTruthy();
    expect(screen.getByText("Mon 11 Jan, 17:00")).toBeTruthy();

    fireEvent.submit(screen.getByRole("button", { name: "Book the class" }).closest("form")!);
    await vi.waitFor(() => expect(action).toHaveBeenCalled());
    const sent = (action.mock.calls[0] as unknown as [FormData])[0];
    expect(sent.get("timezone")).toBe("America/New_York");
    expect(sent.get("tutorTimezone")).toBe("Asia/Kolkata");
    expect(sent.get("studentTimezone")).toBe("America/New_York");
  });

  it("asks for the student's zone when nobody has told us it", () => {
    open(null);
    expect(screen.getByText(/Jeston's time zone is not known yet/)).toBeTruthy();
    expect((screen.getByRole("option", { name: /Student's time/ }) as HTMLOptionElement).disabled).toBe(true);
  });
});

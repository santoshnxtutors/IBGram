import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

import type { AttendanceQueue, TimetableClass } from "../t3-data";

/**
 * The register, rendered.
 *
 * The rules are tested in `t3-rules.test.ts`; this asks the different
 * question — does the control a tutor actually taps exist, with every mark on
 * it, at the shape the brief demands. A rule that is right behind a control
 * nobody can reach is still a broken dashboard.
 *
 * The server actions are mocked: they import `prisma` and the admin
 * commission loader, and nothing here presses a button. The point is what
 * renders.
 */
vi.mock("../t3-actions", () => ({
  markAttendanceAction: vi.fn(async () => ({ ok: true, message: "ok" })),
  markGroupAttendanceAction: vi.fn(async () => ({ ok: true, message: "ok" })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/tutor/attendance",
}));

const { AttendanceBoard } = await import("../../attendance/AttendanceBoard");

const klass = (over: Partial<TimetableClass> = {}): TimetableClass => ({
  id: "s1",
  subject: "Physics HL",
  status: "scheduled",
  mode: "online",
  startsAt: "2026-11-12T10:00:00.000Z",
  endsAt: "2026-11-12T11:00:00.000Z",
  durationMinutes: 60,
  date: "2026-11-12",
  clock: "15:30–16:30",
  studentId: "u1",
  studentName: "Aarav Mehta",
  meetLink: null,
  packageId: "pkg1",
  value: "800.00",
  currency: "INR",
  tutorMark: null,
  studentMark: null,
  hasNote: false,
  clashes: [],
  ...over,
});

const queue = (over: Partial<AttendanceQueue> = {}): AttendanceQueue => ({
  zone: "Asia/Kolkata",
  due: [],
  recent: [],
  ...over,
});

describe("AttendanceBoard — the control a thumb actually hits", () => {
  it("offers all four marks as buttons for each student, not a dropdown", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [{ key: "k", date: "2026-11-12", clock: "15:30–16:30", subject: "Physics HL", classes: [klass()] }],
        })}
      />,
    );

    for (const label of ["Present", "Late", "Absent", "Excused"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("gives a group one control for everybody as well as one per student", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [
            {
              key: "k",
              date: "2026-11-12",
              clock: "15:30–16:30",
              subject: "Physics HL",
              classes: [klass(), klass({ id: "s2", studentName: "Zoya Khan" })],
            },
          ],
        })}
      />,
    );

    expect(screen.getByText(/whole group/i)).toBeInTheDocument();
    // One set of four for the group plus one set per student.
    expect(screen.getAllByRole("button", { name: "Present" })).toHaveLength(3);
    const header = screen.getByText("Physics HL").closest("header") as HTMLElement;
    expect(within(header).getByText(/2 students/)).toBeInTheDocument();
  });

  it("shows no group control for a single class — there is no group to mark", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [{ key: "k", date: "2026-11-12", clock: "15:30–16:30", subject: "Physics HL", classes: [klass()] }],
        })}
      />,
    );
    expect(screen.queryByText(/whole group/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Present" })).toHaveLength(1);
  });

  it("explains an empty queue in a sentence rather than showing an empty box", () => {
    render(<AttendanceBoard queue={queue()} />);
    const heading = screen.getByText(/every class is marked/i);
    expect(heading).toBeInTheDocument();
    expect(screen.getByText(/remaining sessions/i)).toBeInTheDocument();
  });

  it("lets a tutor say they could not attend, without hunting for it", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [{ key: "k", date: "2026-11-12", clock: "15:30–16:30", subject: "Physics HL", classes: [klass()] }],
        })}
      />,
    );
    expect(screen.getByRole("button", { name: /could not attend/i })).toBeInTheDocument();
  });

  it("keeps a marked class correctable instead of closing it off", () => {
    render(<AttendanceBoard queue={queue({ recent: [klass({ status: "completed", studentMark: "present" })] })} />);

    const change = screen.getByRole("button", { name: /change/i });
    expect(change).toHaveAttribute("aria-expanded", "false");
    // The mark is shown as a word beside its dot, never colour alone.
    expect(screen.getByText("Present")).toBeInTheDocument();
  });

  it("names the timezone the times are in", () => {
    render(<AttendanceBoard queue={queue({ zone: "Asia/Dubai" })} />);
    expect(screen.getByText(/Asia\/Dubai/)).toBeInTheDocument();
  });

  it("puts every mark button at a 44px target", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [{ key: "k", date: "2026-11-12", clock: "15:30–16:30", subject: "Physics HL", classes: [klass()] }],
        })}
      />,
    );
    for (const label of ["Present", "Late", "Absent", "Excused"]) {
      // `min-h-11` is 44px in this Tailwind scale. Asserted on the class
      // because jsdom computes no layout — a 2.75rem utility is the only
      // honest thing to check here, and it is the thing that would be dropped
      // by an edit.
      expect(screen.getByRole("button", { name: label }).className).toMatch(/min-h-11/);
    }
  });

  it("groups each class under its own subject and time", () => {
    render(
      <AttendanceBoard
        queue={queue({
          due: [
            { key: "a", date: "2026-11-11", clock: "09:00–10:00", subject: "Maths AA", classes: [klass({ id: "s9" })] },
            { key: "b", date: "2026-11-12", clock: "15:30–16:30", subject: "Physics HL", classes: [klass()] },
          ],
        })}
      />,
    );
    const maths = screen.getByText("Maths AA").closest("header");
    expect(within(maths as HTMLElement).getByText(/09:00–10:00/)).toBeInTheDocument();
  });
});

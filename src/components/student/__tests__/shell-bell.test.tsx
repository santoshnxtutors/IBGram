import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { BELL_REREAD_MS, useShellNotifications } from "../shell-bell";

/**
 * The shell's bell is read when the dashboard opens and at most once a minute
 * after that as the student moves between tabs: each read is a server action,
 * and one per tab switch was a second request on every click.
 */

const mocks = vi.hoisted(() => ({ path: "/student/", load: vi.fn() }));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.path }));
vi.mock("@/app/(dashboard)/student/_components/notification-actions", () => ({ loadMyNotifications: mocks.load }));
vi.mock("@/app/(dashboard)/student/_components/notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("@/lib/student/week", () => ({ viewerZone: () => "Asia/Kolkata" }));

const ANSWER = { ok: true, now: 1, rows: [], truncated: false };

function Probe() {
  const { data, zone } = useShellNotifications();
  return <p>{`${data ? "loaded" : "empty"} ${zone ?? "no zone"}`}</p>;
}

/** Let the read's promise settle and its state land. */
const settle = () => act(async () => {});

describe("useShellNotifications", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
    mocks.path = "/student/";
    mocks.load.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads on the first page, skips a quick tab switch, and reads again once a minute has passed", async () => {
    mocks.load.mockResolvedValue(ANSWER);
    const view = render(<Probe />);
    await settle();
    expect(screen.getByText("loaded Asia/Kolkata")).toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledTimes(1);

    mocks.path = "/student/schedule/";
    view.rerender(<Probe />);
    await settle();
    expect(mocks.load).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + BELL_REREAD_MS);
    mocks.path = "/student/tutors/";
    view.rerender(<Probe />);
    await settle();
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("asks again on the next tab after a failed read", async () => {
    mocks.load.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(ANSWER);
    const view = render(<Probe />);
    await settle();
    expect(screen.getByText("empty Asia/Kolkata")).toBeInTheDocument();

    mocks.path = "/student/schedule/";
    view.rerender(<Probe />);
    await settle();
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(screen.getByText("loaded Asia/Kolkata")).toBeInTheDocument();
  });

  it("keeps an answer that arrives after the student has moved on", async () => {
    let answer: (value: typeof ANSWER) => void = () => undefined;
    mocks.load.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = render(<Probe />);

    mocks.path = "/student/schedule/";
    view.rerender(<Probe />);
    await act(async () => answer(ANSWER));

    expect(screen.getByText("loaded Asia/Kolkata")).toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledTimes(1);
  });
});

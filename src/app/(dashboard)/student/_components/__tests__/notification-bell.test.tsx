import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeNotification } from "@/lib/student/home-loader";

/**
 * The bell in the student shell: it opens, it closes, it says how many are
 * unread in words, and "Mark all read" only clears the badge once the server
 * says it saved.
 */
const h = vi.hoisted(() => ({ mark: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("../notification-actions", () => ({ markStudentNotificationsRead: h.mark }));

const { NotificationBell } = await import("../notification-bell");

const NOW = Date.parse("2026-12-11T09:00:00.000Z");

const row = (id: string, title: string, kind = "class.reminder"): HomeNotification => ({
  id,
  kind,
  title,
  body: null,
  href: "/student/schedule/",
  priority: "normal",
  subjectType: null,
  subjectId: null,
  readAt: null,
  createdAt: new Date(NOW - 60 * 60_000).toISOString(),
});

const ROWS = [row("n1", "Physics HL starts at 4:30 PM"), row("n2", "Priya replied to you", "message.received")];

beforeEach(() => {
  h.mark.mockReset();
});

describe("the notification bell", () => {
  it("names the unread count in words", () => {
    render(<NotificationBell rows={ROWS} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    expect(screen.getByRole("button", { name: "Notifications, 2 unread" })).toBeInTheDocument();
  });

  it("opens its panel, lists the notifications, and closes on Escape", () => {
    render(<NotificationBell rows={ROWS} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    const bell = screen.getByRole("button", { name: /notifications/i });
    expect(bell).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(bell);
    expect(bell).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("region", { name: "Notifications" });
    expect(panel).toHaveAttribute("id", "bell");
    expect(screen.getByText("Physics HL starts at 4:30 PM")).toBeInTheDocument();

    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  });

  it("closes when the page behind it is tapped", () => {
    render(<NotificationBell rows={ROWS} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    fireEvent.click(screen.getByRole("button", { name: /notifications/i }));
    fireEvent.click(screen.getByRole("button", { name: "Close notifications" }));
    expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  });

  it("clears the badge only after the server saves", async () => {
    h.mark.mockResolvedValue({ ok: true });
    render(<NotificationBell rows={ROWS} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    fireEvent.click(screen.getByRole("button", { name: /notifications/i }));
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument());
    expect(h.mark).toHaveBeenCalledWith(["n1", "n2"]);
  });

  it("keeps the badge, and says so, when saving fails", async () => {
    h.mark.mockResolvedValue({ ok: false, error: "That could not be saved." });
    render(<NotificationBell rows={ROWS} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    fireEvent.click(screen.getByRole("button", { name: /notifications/i }));
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That could not be saved.");
    expect(screen.getByRole("button", { name: "Notifications, 2 unread" })).toBeInTheDocument();
  });

  it("speaks plainly when notifications are not set up here", () => {
    render(<NotificationBell rows={null} truncated={false} now={NOW} zone="Asia/Kolkata" panelId="bell" />);
    const bell = screen.getByRole("button", { name: "Notifications are not available yet" });
    fireEvent.click(bell);
    expect(screen.getByText(/aren.t available yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/migration|environment/i)).toBeNull();
  });
});

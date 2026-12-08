import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The command bar's bell and its tray (gaps 20, 21). */

const calls = vi.hoisted(() => ({
  refresh: vi.fn(),
  markAll: vi.fn<() => Promise<{ ok: true; message: string } | { ok: false; error: string }>>(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("../../_lib/notification-actions", () => ({
  markAllNotificationsReadAction: () => calls.markAll(),
}));

import { NotificationTray, type TrayNotice } from "../NotificationTray";

const NOTICES: TrayNotice[] = [
  { id: "n1", title: "Lead breached its SLA", href: "/admin/demand", unread: true, urgent: true, time: "2m ago" },
  { id: "n2", title: "Work handed over", href: null, unread: false, urgent: false, time: "1d ago" },
];

beforeEach(() => {
  calls.refresh.mockReset();
  calls.markAll.mockReset();
});

describe("NotificationTray", () => {
  it("names the unread count on the bell and lists notices when opened", () => {
    render(<NotificationTray unread={1} notices={NOTICES} />);
    const bell = screen.getByRole("button", { name: "Notifications, 1 unread" });
    expect(bell).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(bell);

    expect(bell).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /Lead breached its SLA \(unread, urgent\)/ })).toHaveAttribute(
      "href",
      "/admin/demand",
    );
    // No target of its own: it goes to the inbox.
    expect(screen.getByRole("link", { name: /Work handed over/ })).toHaveAttribute("href", "/admin/inbox");
    expect(screen.getByRole("link", { name: "Open inbox" })).toHaveAttribute("href", "/admin/inbox");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
  });

  it("marks everything read and re-renders the page's badge", async () => {
    calls.markAll.mockResolvedValue({ ok: true, message: "Done" });
    render(<NotificationTray unread={1} notices={NOTICES} />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 unread" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    });

    expect(calls.markAll).toHaveBeenCalledTimes(1);
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });

  it("says why marking failed instead of pretending", async () => {
    calls.markAll.mockResolvedValue({ ok: false, error: "You can no longer open the inbox." });
    render(<NotificationTray unread={2} notices={NOTICES} />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 2 unread" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    });

    expect(screen.getByRole("alert")).toHaveTextContent("You can no longer open the inbox.");
    expect(calls.refresh).not.toHaveBeenCalled();
  });

  it("shows an unreadable inbox as a sentence, and an empty one as nothing new", () => {
    const { unmount } = render(<NotificationTray unread={0} notices={[]} error="Notifications are not available yet." />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(screen.getByRole("status")).toHaveTextContent("Notifications are not available yet.");
    unmount();

    render(<NotificationTray unread={0} notices={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(screen.getByText(/Nothing new/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeInTheDocument();
  });
});

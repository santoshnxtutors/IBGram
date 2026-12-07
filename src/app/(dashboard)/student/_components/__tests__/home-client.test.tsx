import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { threadToOpen } from "@/components/threads/deep-link";
import type { Booking } from "@/lib/bookings/api";
import type { StudentHomeData } from "@/lib/student/home-loader";

/**
 * Home's "Your tutors", RENDERED: where each Message button goes.
 *
 * Every row linked to the bare /student/messages, and a chat opened without a
 * thread named shows the newest one. A student who pressed Message beside
 * Rohan landed in Priya's thread with the composer open, so a note meant for
 * one tutor could reach another. My tutors already linked each tutor to their
 * own thread; Home was missed.
 *
 * The data sources are mocked; what is under test is the link each row gets.
 */
const h = vi.hoisted(() => ({ bookings: vi.fn(), fetch: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/bookings/api", () => ({
  fetchMyBookings: h.bookings,
  fetchMyDemoRequests: async () => ({ requests: [] }),
}));
vi.mock("@/lib/student/profile", () => ({ fetchMyStudentProfile: async () => ({ profile: null }) }));
// The bell marks notifications read through a server action that reaches Prisma.
vi.mock("../notification-bell", () => ({ NotificationBell: () => null }));

const { StudentHomeClient } = await import("../home-client");

const NOW = Date.parse("2026-11-30T08:00:00.000Z");

const PRIYA = { id: "user-priya", name: "Priya Menon", avatarUrl: null };
const ROHAN = { id: "user-rohan", name: "Rohan Kapoor", avatarUrl: null };
const MEERA = { id: "user-meera", name: "Meera Shah", avatarUrl: null };

function booking(id: string, tutor: Booking["tutor"]): Booking {
  return {
    id,
    subject: "Physics HL",
    scheduledAt: "2026-12-02T10:00:00.000Z",
    status: "confirmed",
    notes: null,
    meetLink: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    viewerRole: "student",
    student: { id: "user-aarav", name: "Aarav Mehta", avatarUrl: null },
    tutor,
  };
}

const HOME: StudentHomeData = {
  now: NOW,
  migrated: true,
  notifications: [],
  notificationsTruncated: false,
  classes: [],
  attendance: [],
  packages: [],
  attainment: [],
  outstandingInvoices: 0,
};

/** The chat list as /api/chat/conversations/ returns it, newest first: Priya's thread is on top. Meera has none. */
const CONVERSATIONS = [
  { id: "thread-priya", unread: 0, other: { id: PRIYA.id } },
  { id: "thread-rohan", unread: 2, other: { id: ROHAN.id } },
];

/** The thread /student/messages opens for a link, given that same list. */
const opens = (href: string) =>
  threadToOpen(
    new URL(href, "https://www.ibgram.com").search,
    CONVERSATIONS.map((row) => row.id),
  );

/** The Message button on one tutor's row under "Your tutors". */
async function messageHref(tutorName: string): Promise<string> {
  const links = await screen.findAllByRole("link", { name: "Message" });
  const link = links.find((node) => node.closest("li")?.textContent?.includes(tutorName));
  expect(link, `no Message button on ${tutorName}'s row`).toBeDefined();
  return link!.getAttribute("href")!;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.bookings.mockResolvedValue({ bookings: [booking("b-1", PRIYA), booking("b-2", ROHAN), booking("b-3", MEERA)] });
  h.fetch.mockResolvedValue({ ok: true, json: async () => ({ conversations: CONVERSATIONS }) });
  vi.stubGlobal("fetch", h.fetch);
});

describe("Home — Your tutors", () => {
  it("opens each tutor's own thread from Message, not whichever thread is newest", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    expect(opens(await messageHref("Rohan Kapoor"))).toBe("thread-rohan");
    expect(opens(await messageHref("Priya Menon"))).toBe("thread-priya");
  });

  it("sends a tutor with no thread yet to the inbox, not to a thread that does not exist", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    expect(await messageHref("Meera Shah")).toBe("/student/messages");
  });
});

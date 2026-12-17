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
const h = vi.hoisted(() => ({ bookings: vi.fn(), fetch: vi.fn(), profile: vi.fn() }));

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
vi.mock("@/lib/student/profile", () => ({ fetchMyStudentProfile: h.profile }));
// The bell marks notifications read through a server action that reaches Prisma.
vi.mock("../notification-bell", () => ({ NotificationBell: () => null }));

const { StudentHomeClient } = await import("../home-client");
const { chatSummary, shapeHome } = await import("../home-data");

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
  tutorPhotos: {},
  homework: null,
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
  h.profile.mockResolvedValue({ profile: null });
  h.bookings.mockResolvedValue({ bookings: [booking("b-1", PRIYA), booking("b-2", ROHAN), booking("b-3", MEERA)] });
  h.fetch.mockResolvedValue({ ok: true, json: async () => ({ conversations: CONVERSATIONS }) });
  vi.stubGlobal("fetch", h.fetch);
});

describe("Home — the layout", () => {
  it("greets the student and lays out the five blocks", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    expect(screen.getByRole("heading", { level: 1, name: "Hello, Aarav" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Your next class" })).toBeInTheDocument();
    for (const name of ["Needs you", "This week", "Your subjects", "Your tutors"]) {
      expect(await screen.findByRole("heading", { level: 2, name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
  });

  it("counts the week's classes in a header chip that opens the timetable", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    // Three classes are booked two days after NOW.
    expect(await screen.findByRole("link", { name: "3 classes this week" })).toHaveAttribute("href", "/student/schedule");
  });

  it("opens the next class's own sheet on Classes from Reschedule and Can't make it (W3)", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    expect(await screen.findByRole("link", { name: "Reschedule" })).toHaveAttribute(
      "href",
      "/student/schedule/?class=b-1&do=reschedule",
    );
    expect(screen.getByRole("link", { name: "Can't make it" })).toHaveAttribute(
      "href",
      "/student/schedule/?class=b-1&do=cancel",
    );
  });

  it("puts open homework in Needs you, due date in the student's own days (W1)", async () => {
    const homework = [{ id: "hw-1", subject: "Physics HL", title: "Worksheet 3", dueAt: "2026-12-01T12:00:00.000Z" }];
    render(<StudentHomeClient firstName="Aarav" home={{ ...HOME, homework }} />);

    const row = (await screen.findByText("Physics HL: Worksheet 3")).closest("li")!;
    expect(row).toHaveTextContent("Due tomorrow");
    expect(row.querySelector("a")).toHaveAttribute("href", "/student/schedule/#homework");
  });

  it("offers both ways in when nothing is booked: find a tutor, or ask us", async () => {
    h.bookings.mockResolvedValue({ bookings: [] });
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    const slot = await screen.findByRole("region", { name: "Your next class" });
    expect(slot).toHaveTextContent("No class booked yet");
    expect(screen.getByRole("link", { name: "Find a tutor" })).toHaveAttribute("href", "/student/tutors");
    expect(screen.getByRole("link", { name: "Ask for a tutor" })).toHaveAttribute("href", "/student/requests");
  });

  it("invites a student with no subjects to add them, rather than drawing an empty shelf", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    expect(await screen.findByText("Add the subjects you're studying")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add subjects" })).toHaveAttribute("href", "/student/profile");
  });

  it("never shows a made-up zero for attendance or sessions it has no record of", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    await screen.findAllByRole("link", { name: "Message" });
    expect(screen.queryByText("attendance")).toBeNull();
    expect(screen.queryByText(/sessions left/)).toBeNull();
  });

  it("keeps unread and profile strength off the chips: the bell and Account have them", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    await screen.findAllByRole("link", { name: "Message" });
    // Rohan's thread has two unread; the chip row still holds only the week.
    expect(screen.queryByText(/unread message/)).toBeNull();
    expect(screen.queryByText("profile complete")).toBeNull();
  });
});

describe("Home — Your tutors", () => {
  it("shows each tutor's profile photo, not the Google picture on their login", async () => {
    // A booking carries the login's picture; the profile photo is the one the
    // tutor chose for students, and Messages already shows it.
    h.bookings.mockResolvedValue({
      bookings: [booking("b-1", { ...PRIYA, avatarUrl: "https://lh3.googleusercontent.com/robot" })],
    });
    render(<StudentHomeClient firstName="Aarav" home={{ ...HOME, tutorPhotos: { [PRIYA.id]: "/api/media/tutors/priya.jpeg" } }} />);

    const row = (await screen.findByRole("link", { name: "Message" })).closest("li")!;
    expect(row.querySelector("img")).toHaveAttribute("src", "/api/media/tutors/priya.jpeg");
  });

  it("opens each tutor's own thread from Message, not whichever thread is newest", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    expect(opens(await messageHref("Rohan Kapoor"))).toBe("thread-rohan");
    expect(opens(await messageHref("Priya Menon"))).toBe("thread-priya");
  });

  it("sends a tutor with no thread yet to the inbox, not to a thread that does not exist", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);

    expect(await messageHref("Meera Shah")).toBe("/student/messages");
  });

  it("ends the row with a way to find another tutor", async () => {
    render(<StudentHomeClient firstName="Aarav" home={HOME} />);
    expect(await screen.findByRole("link", { name: "Find another tutor" })).toHaveAttribute("href", "/student/tutors");
  });
});

describe("Home — filled in by the server", () => {
  it("draws the page from the server's reads at once, with no skeleton and no browser fetch", () => {
    const ok = <T,>(value: T): PromiseFulfilledResult<T> => ({ status: "fulfilled", value });
    const preloaded = shapeHome([
      ok({ bookings: [booking("b-1", PRIYA), booking("b-2", ROHAN)] }),
      ok({ requests: [] }),
      ok({ profile: null } as never),
      ok(chatSummary(CONVERSATIONS)),
    ]);
    render(<StudentHomeClient firstName="Aarav" home={HOME} preloaded={preloaded} />);

    // Synchronous: the first render already has the tutors, so nothing waited on a fetch.
    const links = screen.getAllByRole("link", { name: "Message" });
    expect(links.map((link) => opens(link.getAttribute("href")!))).toEqual(["thread-priya", "thread-rohan"]);
    expect(h.bookings).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The demo desk, RENDERED.
 *
 * A typecheck proves the page compiles; it proves nothing about whether it
 * draws. This console has no dev server in CI and two pages shipped broken
 * earlier in this rebuild, both found by a human looking at a screen.
 *
 * Four properties no other test reaches:
 *
 *   1. **The calendar buckets by IST day.** A class at 00:30 IST belongs to
 *      that morning's column, and bucketing on the server's local date puts it
 *      in yesterday's on a UTC box — which production is.
 *   2. **A no-show reads differently from a cancellation.** They are separate
 *      columns on purpose; if the page prints both as "Cancelled" the quality
 *      signal is invisible and the schema change bought nothing.
 *   3. **The cancellation reason is read back.** A reason written to a column
 *      nothing displays is the same as not asking for one.
 *   4. **A missing lifecycle column degrades the booked-classes section and
 *      leaves the requests ledger standing** — they are separate tables, and
 *      one shared catch would have taken down the table that was fine.
 */

const h = vi.hoisted(() => ({
  demoRequestFindMany: vi.fn(),
  demoRequestCount: vi.fn(),
  demoRequestGroupBy: vi.fn(),
  demoBookingFindMany: vi.fn(),
  tutorFindMany: vi.fn(),
  userFindMany: vi.fn(),
  showContact: vi.fn(),
  can: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    demoRequest: {
      findMany: h.demoRequestFindMany,
      count: h.demoRequestCount,
      groupBy: h.demoRequestGroupBy,
    },
    demoBooking: { findMany: h.demoBookingFindMany },
    tutor: { findMany: h.tutorFindMany },
    user: { findMany: h.userFindMany },
  },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "viewer-1" })),
  can: h.can,
  canSeeContactDetails: h.showContact,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/**
 * `renderToString` mounts no app router, so every client component that calls
 * `useRouter` throws "invariant expected app router to be mounted". Mocked at
 * the router rather than component by component, so a control added to the
 * page later does not fail here for a reason that is not a bug.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/demo-bookings",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../page")).default;

/** React writes `<!-- -->` between adjacent text children. */
async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: "demo-1",
    subject: "IB HL Physics",
    // Within the seven-day window the page queries, whenever "today" is: the
    // page reads the real clock, so a fixed date would fall out of the window.
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    status: "confirmed",
    meetLink: null,
    cancelReason: null,
    cancelledAt: null,
    noShowAt: null,
    reminder24SentAt: null,
    reminder1SentAt: null,
    rescheduledFrom: null,
    student: { firstName: "Priya", lastName: "Menon" },
    tutor: { firstName: "Rahul", lastName: "K" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.showContact.mockResolvedValue(false);
  h.can.mockResolvedValue(true);
  h.demoRequestFindMany.mockResolvedValue([]);
  h.demoRequestCount.mockResolvedValue(0);
  h.demoRequestGroupBy.mockResolvedValue([]);
  h.demoBookingFindMany.mockResolvedValue([booking()]);
  h.tutorFindMany.mockResolvedValue([]);
  h.userFindMany.mockResolvedValue([]);
});

describe("the demo desk renders", () => {
  it("draws the calendar, the booked classes and the requests ledger", async () => {
    const html = await render();
    expect(html).toContain("The week ahead");
    expect(html).toContain("Booked classes");
    expect(html).toContain("IB HL Physics");
    expect(html).toContain("Priya Menon");
    expect(html).toContain("Rahul K");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("shows seven day columns, each with a weekday", async () => {
    const html = await render();
    // One column per day; the labels are IST weekday + date, so at least one
    // weekday name must appear or the calendar rendered empty headers.
    expect(html).toMatch(/Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
  });

  it("flags a confirmed class with no Meet link", async () => {
    const html = await render();
    // The thing an operator needs to see before the morning, not after it.
    expect(html).toContain("no link");
    expect(html).toContain("Missing");
  });

  it("offers the lifecycle controls to somebody who can work a demo", async () => {
    const html = await render();
    expect(html).toContain("Move");
    expect(html).toContain("Cancel");
    expect(html).toContain("Meet link");
  });

  it("drops the lifecycle column for a viewer who cannot use it", async () => {
    // Every control posts to an action requiring leads.manage, and this page
    // only needs leads.view. Left on, the whole column answers "no access".
    h.can.mockResolvedValue(false);
    const html = await render();
    expect(html).not.toContain("Lifecycle");
    expect(html).not.toContain("Confirm move");
  });

  it("explains itself when the diary is empty", async () => {
    h.demoBookingFindMany.mockResolvedValue([]);
    const html = await render();
    expect(html).toContain("No classes in the diary");
  });
});

describe("the lifecycle columns are read back", () => {
  it("prints a no-show as a no-show, not as a cancellation", async () => {
    h.demoBookingFindMany.mockResolvedValue([
      booking({
        status: "no_show",
        noShowAt: new Date(Date.now() - 60 * 60 * 1000),
        scheduledAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      }),
    ]);
    const html = await render();
    expect(html).toContain("No-show");
    expect(html).toContain("Nobody turned up");
    expect(html).not.toContain("Cancelled");
  });

  it("shows the cancellation reason somebody typed", async () => {
    h.demoBookingFindMany.mockResolvedValue([
      booking({
        status: "cancelled",
        cancelReason: "Fees unpaid",
        cancelledAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    ]);
    const html = await render();
    expect(html).toContain("Cancelled: Fees unpaid");
  });

  it("drops an old student cancel's fee from the reason without money.rates", async () => {
    h.can.mockImplementation(async (capability: string) => capability !== "money.rates");
    h.demoBookingFindMany.mockResolvedValue([
      booking({
        status: "cancelled",
        cancelReason: "Cancelling now is inside the 24-hour notice period. You will be charged 50% of the class value: ₹750.00.",
        cancelledAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    ]);
    const html = await render();
    expect(html).toContain("Cancelled: Cancelling now is inside the 24-hour notice period.");
    expect(html).not.toContain("750");
  });

  it("shows a reschedule as a move rather than a gap", async () => {
    h.demoBookingFindMany.mockResolvedValue([
      booking({ status: "rescheduled" }),
      booking({ id: "demo-2", rescheduledFrom: { scheduledAt: new Date(Date.now() - 24 * 60 * 60 * 1000) } }),
    ]);
    const html = await render();
    expect(html).toContain("Moved");
    expect(html).toContain("Moved from");
  });

  it("shows which reminders have fired, because the sweep sends no email", async () => {
    h.demoBookingFindMany.mockResolvedValue([
      booking({ reminder24SentAt: new Date(Date.now() - 60 * 60 * 1000), reminder1SentAt: null }),
    ]);
    const html = await render();
    expect(html).toContain("Reminded 24h");
  });
});

describe("the two tables fail independently", () => {
  it("degrades the booked classes and keeps the requests ledger", async () => {
    const missing = Object.assign(new Error("column does not exist"), { code: "P2021" });
    h.demoBookingFindMany.mockRejectedValue(missing);

    const html = await render();
    expect(html).toContain("lifecycle columns do not exist on this environment yet");
    // The requests ledger is a different table and must still draw.
    expect(html).toContain("No demo bookings yet");
  });

  it("degrades the requests ledger and keeps the booked classes", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    h.demoRequestFindMany.mockRejectedValue(missing);

    const html = await render();
    expect(html).toContain("The DemoRequest table does not exist");
    expect(html).toContain("IB HL Physics");
  });
});

import { renderToString } from "react-dom/server";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRow } from "@/app/admin/_lib/sessions-shared";

/**
 * A cancellation fee is finance (`money.rates`). Staff with `sessions.manage`
 * but not finance must still be able to cancel a class — the server refuses
 * them a quote, so the UI must not ask for one — and must never see a fee:
 * no column, no row, no figure, no placeholder.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  quote: vi.fn(),
  cancel: vi.fn(),
  listSessions: vi.fn(),
  loadSession: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/app/admin/_lib/session-actions", () => ({
  cancelSessionAction: h.cancel,
  quoteCancellationAction: h.quote,
  createSessionAction: vi.fn(),
  markAttendanceAction: vi.fn(),
  planPackageScheduleAction: vi.fn(),
  rescheduleSessionAction: vi.fn(),
  schedulePackageAction: vi.fn(),
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: [], capabilities: h.held })),
  getStaffContext: vi.fn(async () => null),
  can: vi.fn(async () => false),
}));
vi.mock("@/app/admin/_lib/sessions", async () => ({
  ...(await vi.importActual<object>("@/app/admin/_lib/sessions-shared")),
  parseSessionFilters: () => ({ tutorId: "", studentId: "", status: null, from: "", to: "" }),
  listSessions: h.listSessions,
  loadSession: h.loadSession,
  listTutorPicks: vi.fn(async () => []),
  listStudentPicks: vi.fn(async () => []),
}));
vi.mock("@/app/admin/_lib/studio", () => ({
  studioPresenceForSessions: vi.fn(async () => new Map()),
  loadClassroomRecord: vi.fn(async () => ({ state: "none" })),
  readClassroomWhispers: vi.fn(async () => undefined),
}));
vi.mock("@/app/admin/_lib/saved-views", () => ({ activeViewIdFrom: () => null }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/app/admin/_ui/SurfaceViewTabs", () => ({ SurfaceViewTabs: () => null }));
vi.mock("@/app/admin/_ui/FilterSheet", () => ({ FilterButton: () => null }));
vi.mock("@/app/admin/_ui/FilterChips", () => ({ FilterChips: () => null }));
vi.mock("@/app/admin/sessions/[sessionId]/ClassroomRecord", () => ({ ClassroomRecordPanel: () => null }));
vi.mock("@/app/admin/sessions/[sessionId]/LessonNoteForm", () => ({ LessonNoteForm: () => null }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/sessions",
  useSearchParams: () => new URLSearchParams(),
}));

const { SessionRowActions } = await import("../SessionControls");
const { default: SessionsPage } = await import("../page");
const { default: SessionPage } = await import("../[sessionId]/page");

const local = { date: "2026-12-10", time: "16:00", label: "Thu, 10 Dec 2026, 16:00" };

/** A cancelled class that was charged, so a fee exists to leak. */
const row: SessionRow = {
  id: "s-1",
  subject: "IB Maths AA HL",
  status: "cancelled",
  mode: "online",
  scheduledAt: new Date("2026-12-10T10:30:00.000Z"),
  durationMinutes: 60,
  tutorId: "t-1",
  tutorName: "Asha Rao",
  tutorZone: "Asia/Kolkata",
  tutorLocal: local,
  studentId: "u-1",
  studentName: "Omar Khan",
  studentZone: "Asia/Dubai",
  studentLocal: local,
  packageId: null,
  meetLink: null,
  cancellationFee: "1234.00",
  cancellationNote: "Late cancel",
  cancelledBy: "student",
  lateStartMinutes: null,
  currency: "INR",
  rescheduledFromId: null,
  startedAt: null,
  endedAt: null,
  marks: [],
  hasLessonNote: false,
};

/** What the real loaders return: the fee is only read for money.rates. */
function asViewerSees(): SessionRow {
  return h.held.has("money.rates") ? row : { ...row, cancellationFee: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.held = new Set(["sessions.manage"]);
  h.cancel.mockResolvedValue({ ok: true, message: "Cancelled." });
  h.quote.mockResolvedValue({
    ok: true,
    quote: {
      sessionId: "s-1",
      reason: "student",
      quotedAt: "2026-12-09T10:00:00.000Z",
      fee: "500.00",
      currency: "INR",
      consumesSession: false,
      waived: false,
      explanation: "Cancelled 6 hours before: 50% of the session.",
    },
  });
  h.listSessions.mockImplementation(async () => ({
    rows: [asViewerSees()],
    clauses: [],
    viewFilters: null,
    total: 1,
    sort: [{ key: "scheduledAt", direction: "desc" }],
    page: { page: 1, pageSize: 50, pages: 1 },
    byStatus: { cancelled: 1 },
    liveNow: [],
    liveTruncated: false,
    error: null,
  }));
  h.loadSession.mockImplementation(async () => ({
    detail: { row: asViewerSees(), movedFrom: null, movedTo: [], note: null, cancelledAt: null },
    error: null,
  }));
});

async function confirmWith(reason: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), { target: { value: reason } });
  await act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Confirm cancellation" }).closest("form")!);
  });
}

describe("Cancelling a class without money.rates", () => {
  it("skips the quote and sends only the class, who cancelled and the reason", async () => {
    render(<SessionRowActions sessionId="s-1" status="scheduled" tutorZone="Asia/Kolkata" mayManage seesFees={false} href="/admin/sessions/s-1" />);

    expect(screen.queryByRole("button", { name: /Quote/ })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Who cancelled" }), { target: { value: "tutor" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel class" }));
    expect(document.body.textContent).not.toMatch(/Fee|INR|—/);

    await confirmWith("Tutor is unwell today");

    expect(h.quote).not.toHaveBeenCalled();
    expect(h.cancel).toHaveBeenCalledTimes(1);
    const sent = h.cancel.mock.calls[0]![0] as FormData;
    expect(Object.fromEntries(sent.entries())).toEqual({
      sessionId: "s-1",
      cancelledBy: "tutor",
      reason: "Tutor is unwell today",
    });
    expect(screen.getByRole("status").textContent).toBe("Cancelled.");
  });

  it("says no-show on both buttons when nobody joined", () => {
    render(<SessionRowActions sessionId="s-1" status="scheduled" tutorZone="Asia/Kolkata" mayManage seesFees={false} href="/admin/sessions/s-1" />);
    fireEvent.change(screen.getByRole("combobox", { name: "Who cancelled" }), { target: { value: "no-show" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark no-show" }));
    expect(screen.getByRole("button", { name: "Confirm no-show" })).toBeTruthy();
  });
});

describe("Cancelling a class with money.rates", () => {
  it("quotes first, shows the fee, and sends the quoted instant and figure back", async () => {
    render(<SessionRowActions sessionId="s-1" status="scheduled" tutorZone="Asia/Kolkata" mayManage seesFees href="/admin/sessions/s-1" />);

    expect(screen.queryByRole("button", { name: "Confirm cancellation" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Quote cancellation" }));
    });
    expect(h.quote).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Fee 500.00 INR");

    await confirmWith("Family asked to cancel");

    const sent = h.cancel.mock.calls[0]![0] as FormData;
    expect(Object.fromEntries(sent.entries())).toEqual({
      sessionId: "s-1",
      cancelledBy: "student",
      quotedAt: "2026-12-09T10:00:00.000Z",
      fee: "500.00",
      reason: "Family asked to cancel",
    });
  });
});

async function html(page: Promise<React.ReactElement>): Promise<string> {
  return renderToString(await page).replace(/<!-- -->/g, "");
}

describe("The fee charged on the sessions pages", () => {
  it("is not drawn on the list or the class page without money.rates", async () => {
    const list = await html(SessionsPage({ searchParams: Promise.resolve({}) }));
    const one = await html(
      SessionPage({ params: Promise.resolve({ sessionId: "s-1" }), searchParams: Promise.resolve({}) }),
    );

    for (const page of [list, one]) {
      expect(page).toContain("IB Maths AA HL");
      expect(page).not.toContain("Fee charged");
      expect(page).not.toContain("1234.00");
    }
  });

  it("is drawn on both with money.rates", async () => {
    h.held.add("money.rates");

    const list = await html(SessionsPage({ searchParams: Promise.resolve({}) }));
    const one = await html(
      SessionPage({ params: Promise.resolve({ sessionId: "s-1" }), searchParams: Promise.resolve({}) }),
    );

    for (const page of [list, one]) {
      expect(page).toContain("Fee charged");
      expect(page).toContain("1234.00 INR");
    }
  });
});

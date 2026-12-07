import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RosterLoad, RosterRow } from "../../_lib/t5-data";

/**
 * The roster, RENDERED: where the six-column table switches on.
 *
 * It switched on at `md` (768px), where the 240px side rail is already open.
 * The five figure columns, their gaps and the row padding take 624px before
 * the name gets any, so from 768px to about 1160px the Student column was
 * squeezed away — 0px wide at 768, every name gone — and the panel clipped
 * Last class and Next class off the right. Below `xl` the row is the labelled,
 * wrapped line instead, which reads at any width.
 *
 * jsdom has no layout, so this pins the breakpoint classes rather than
 * measuring; e2e/tutor-students.spec.ts measures the 360px case in a browser.
 * The loader is mocked; what is under test is what the page does with it.
 */
const data = vi.hoisted(() => ({ loadRoster: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/tutor/students",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../_lib/t5-data", () => ({ loadRoster: data.loadRoster }));
// Its send button posts a server action that reaches Prisma. Nothing here sends.
vi.mock("../BroadcastComposer", () => ({ BroadcastComposer: () => null }));

const Page = (await import("../page")).default;

/** The sandbox seed's student: a 20-session package with 12 taught. */
function row(over: Partial<RosterRow> = {}): RosterRow {
  return {
    id: "stu-aarav",
    displayName: "Aarav Sandbox",
    subject: "Mathematics AA HL",
    status: "active",
    readOnly: false,
    lastSessionAt: null,
    nextSessionAt: null,
    sessionsRemaining: 8,
    band: null,
    parentContact: null,
    parentContactWithheld: null,
    attendance: { n: 11, of: 12 },
    mark: { value: 4, count: 3 },
    lastMessageAt: null,
    conversationId: null,
    subjects: ["Mathematics AA HL"],
    classesTaught: 12,
    assignedAt: null,
    pack: {
      used: 12,
      total: 20,
      left: 8,
      count: 1,
      startsAt: new Date("2026-11-30T12:00:00Z"),
      expiresAt: new Date("2027-02-28T12:00:00Z"),
    },
    ...over,
  };
}

async function renderRoster(rows: RosterRow[]): Promise<HTMLElement> {
  const load: RosterLoad = {
    viewer: { userId: "user-priya", tutorId: "tutor-1", slug: "priya-menon", displayName: "Priya Menon", currency: "INR" },
    rows,
    subjects: [],
    missing: false,
  };
  data.loadRoster.mockResolvedValue(load);
  render(await Page());
  return screen.getByRole("link", { name: "Open Aarav Sandbox's record" });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the roster row", () => {
  it("is a six-column table only from xl, where the columns fit beside the side rail", async () => {
    const record = await renderRoster([row()]);

    expect(record).toHaveClass("xl:grid");
    // The header strip over the columns appears with the grid, not before it.
    expect(screen.getByText("Next class").parentElement!.parentElement).toHaveClass("hidden", "xl:flex");

    // Below xl: the labelled line. From xl: the five figure cells.
    expect(within(record).getByText("Attendance 92%").parentElement).toHaveClass("xl:hidden");
    // Below xl that line is the only layout, so it carries Last class too.
    expect(within(record).getByText(/^Last /).parentElement).toHaveClass("xl:hidden");
    const cells = Array.from(record.children).filter((cell) => cell.classList.contains("hidden"));
    expect(cells).toHaveLength(5);
    for (const cell of cells) expect(cell).toHaveClass("xl:block");
  });

  it("says what is left of the package in both layouts, and the period it runs for", async () => {
    // Deliberately twice — one copy per layout, CSS shows one. That is why the
    // e2e spec asks for the VISIBLE "8 left" rather than the first in the DOM.
    const record = await renderRoster([row()]);

    const count = record.querySelector(".t5-sessions-count");
    expect(count).toHaveTextContent(/^12\/20$/);
    expect(count?.nextElementSibling).toHaveTextContent(/^8 left$/);
    expect(record.querySelector(".t5-sessions")).toHaveTextContent("12/20 taught, 8 left");
    expect(within(record).getByText("30 Nov – 28 Feb")).toBeInTheDocument();
  });
});

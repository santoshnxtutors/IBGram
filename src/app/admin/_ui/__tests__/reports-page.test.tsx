import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * /admin/system/reports, from the reader's side.
 *
 * The page's server half only loads rows and turns every instant into a label;
 * everything a person actually sees is rendered by ReportsClient from plain
 * props, so that is what these cover. The server actions it imports reach
 * Prisma at module load, and the subject here is the panel rather than a
 * database, so they are stubbed — `createReportAction` and
 * `previewReportRunsAction` among them, because the builder the panel mounts
 * imports the same module.
 */
vi.mock("../../_lib/report-actions", () => ({
  setReportActiveAction: vi.fn(async () => ({ ok: true })),
  deleteReportAction: vi.fn(async () => ({ ok: true })),
  createReportAction: vi.fn(async () => ({ ok: true })),
  previewReportRunsAction: vi.fn(async () => ({ ok: true, runs: [] })),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import {
  ReportsClient,
  type ReportRow,
  type ReportsClientProps,
} from "../../system/reports/ReportsClient";

/** 09:30 IST on Monday 9 November 2026. */
const NOW = "2026-11-09T04:00:00.000Z";

const SENDS = [
  { at: "2026-11-16T02:30:00.000Z", label: "Mon 16 Nov 2026, 08:00 IST" },
  { at: "2026-11-23T02:30:00.000Z", label: "Mon 23 Nov 2026, 08:00 IST" },
  { at: "2026-11-30T02:30:00.000Z", label: "Mon 30 Nov 2026, 08:00 IST" },
];

function report(overrides: Partial<ReportRow> = {}): ReportRow {
  return {
    id: "rep_1",
    name: "New leads, every Monday",
    savedViewName: "Hot leads",
    savedViewHref: "/admin/leads?f=status%3Ais%3Anew&view=view_1",
    surfaceLabel: "Leads & messages",
    summary: "Every Monday at 08:00 IST",
    format: "csv",
    recipients: ["asha@ibgram.com", "santosh@ibgram.com"],
    active: true,
    lastRunLabel: "Mon 2 Nov 2026, 08:00 IST",
    lastError: null,
    nextRunIso: SENDS[0]!.at,
    nextSends: SENDS,
    ...overrides,
  };
}

function props(overrides: Partial<ReportsClientProps> = {}): ReportsClientProps {
  return {
    basePath: "/admin/system/reports",
    reports: [report()],
    views: [{ id: "view_1", name: "Hot leads", surfaceLabel: "Leads & messages" }],
    nowIso: NOW,
    mayExport: true,
    blockedReason: null,
    newViewHref: "/admin/leads",
    newViewLabel: "Leads & messages",
    defaultRecipients: ["asha@ibgram.com"],
    initialRuns: SENDS,
    ...overrides,
  };
}

describe("the scheduled reports page", () => {
  it("lists a report with the view it sends, its cadence and its next three sends", () => {
    render(<ReportsClient {...props()} />);

    expect(screen.getByRole("heading", { name: "New leads, every Monday" })).toBeInTheDocument();
    expect(screen.getByText(/Every Monday at 08:00 IST/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Hot leads" })).toHaveAttribute(
      "href",
      "/admin/leads?f=status%3Ais%3Anew&view=view_1",
    );

    for (const send of SENDS) {
      expect(screen.getByText(send.label)).toBeInTheDocument();
    }

    expect(screen.getByText("asha@ibgram.com")).toBeInTheDocument();
    expect(screen.getByText("santosh@ibgram.com")).toBeInTheDocument();
    expect(screen.getByText("Last attempted Mon 2 Nov 2026, 08:00 IST.")).toBeInTheDocument();
  });

  it("says so when a report has never been sent", () => {
    render(<ReportsClient {...props({ reports: [report({ lastRunLabel: null })] })} />);
    expect(screen.getByText("Not sent yet.")).toBeInTheDocument();
  });

  it("marks a paused report and says its send times will not happen", () => {
    render(<ReportsClient {...props({ reports: [report({ active: false })] })} />);

    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.getByText("Paused, so none of these will be sent.")).toBeInTheDocument();
    // The control offers the way back, not the state it is already in.
    expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
  });

  it("surfaces a failed send above the schedule, as an alert", () => {
    render(
      <ReportsClient
        {...props({ reports: [report({ lastError: "SMTP 550: mailbox unavailable" })] })}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Last send failed: SMTP 550: mailbox unavailable");

    // Prominence is positional as well as loud: a silent failure must be read
    // before the reassuring list of future sends.
    const firstSend = screen.getByText(SENDS[0]!.label);
    expect(alert.compareDocumentPosition(firstSend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("flags an active report whose send time has already passed", () => {
    // `now` comes from the server, so this is decided by props and not a clock.
    render(
      <ReportsClient
        {...props({ reports: [report({ nextRunIso: "2026-11-02T02:30:00.000Z" })] })}
      />,
    );
    expect(screen.getByText(/Overdue/)).toBeInTheDocument();
  });

  it("does not call a paused report overdue — it is not waiting on anything", () => {
    render(
      <ReportsClient
        {...props({ reports: [report({ active: false, nextRunIso: "2026-11-02T02:30:00.000Z" })] })}
      />,
    );
    expect(screen.queryByText(/Overdue/)).not.toBeInTheDocument();
  });

  it("explains itself and points somewhere when there are no saved views", () => {
    render(<ReportsClient {...props({ reports: [], views: [] })} />);

    expect(screen.getByText(/no saved views yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Leads & messages/ })).toHaveAttribute(
      "href",
      "/admin/leads",
    );
    // No empty dropdown, and no form that cannot be submitted.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New report" })).not.toBeInTheDocument();
  });

  it("refuses to offer scheduling without the export capability", () => {
    render(<ReportsClient {...props({ mayExport: false })} />);

    expect(screen.getByText(/needs the/)).toHaveTextContent("Export data");
    expect(screen.queryByRole("button", { name: "New report" })).not.toBeInTheDocument();
  });

  it("opens the builder on a chosen saved view", () => {
    render(<ReportsClient {...props()} />);

    fireEvent.click(screen.getByRole("button", { name: "New report" }));

    expect(screen.getByLabelText("Saved view to send")).toHaveValue("view_1");
    expect(screen.getByRole("button", { name: "Schedule this report" })).toBeInTheDocument();
    // The builder seeds its name from the view it points at.
    expect(screen.getByLabelText("Report name")).toHaveValue("Hot leads report");
  });

  it("opens straight into the builder when nothing is scheduled yet", () => {
    render(<ReportsClient {...props({ reports: [] })} />);

    expect(screen.getByText(/Nothing is scheduled/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Schedule this report" })).toBeInTheDocument();
  });
});

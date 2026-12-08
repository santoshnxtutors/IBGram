import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("../../_components/AdminShell", () => ({ AdminShell: () => null }));
vi.mock("../../_lib/access", () => ({
  getStaffContext: vi.fn(),
  isMissingTableError: () => false,
  requireConfirmed: vi.fn(),
}));
vi.mock("../../_lib/audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: vi.fn(),
  mutateAs: vi.fn(),
  recordActivity: vi.fn(),
  recordExport: vi.fn(),
}));

import type { LogPage } from "../../_lib/logs-admin";
import { recordActivity } from "../../_lib/audit";
import { LogCapBanner, recordLogView, withCursor } from "../_chrome";

const PAGE: LogPage = {
  rows: [],
  matched: 900,
  allTime: 1000,
  capped: true,
  older: "2026-12-01T10:00:00.000Z~audit-1",
  notMigrated: false,
  error: null,
};
const FILTERS = { window: "30", days: 30, q: "refund", kind: "" };

describe("LogCapBanner", () => {
  it("links the next older page, keeping the filter", () => {
    const html = renderToStaticMarkup(<LogCapBanner surface="audit" filters={FILTERS} page={PAGE} />);
    // next/link drops the trailing slash outside a Next build (trailingSlash lives in next.config).
    expect(html).toMatch(/href="\/admin\/logs\/audit\/?\?q=refund&amp;before=2026-12-01T10%3A00%3A00\.000Z~audit-1"/);
    expect(html).toContain("Older changes");
    expect(html).not.toContain("Newest");
  });

  it("on an older page, offers the way back and does not claim rows are outside the window", () => {
    const html = renderToStaticMarkup(
      <LogCapBanner
        surface="audit"
        filters={{ ...FILTERS, before: { at: new Date("2026-12-01T10:00:00.000Z"), id: "audit-1" } }}
        page={{ ...PAGE, older: null }}
      />,
    );
    expect(html).toMatch(/href="\/admin\/logs\/audit\/?\?q=refund"/);
    expect(html).toContain("Newest");
    expect(html).toContain("from before the last page");
    expect(html).not.toContain("outside it");
  });

  it("adds the cursor to a bare path and to one with a query", () => {
    expect(withCursor("/admin/logs/audit/", "t~1")).toBe("/admin/logs/audit/?before=t~1");
    expect(withCursor("/admin/logs/audit/?kind=money", null)).toBe("/admin/logs/audit/?kind=money");
  });
});

describe("following a log", () => {
  it("records the read once, not on every refresh", async () => {
    await recordLogView("/admin/logs/app/?follow=1", undefined, true);
    await recordLogView("/admin/logs/app/?follow=1", undefined, true);
    expect(recordActivity).toHaveBeenCalledTimes(1);

    // An ordinary open is always recorded.
    await recordLogView("/admin/logs/app/", undefined);
    await recordLogView("/admin/logs/app/", undefined);
    expect(recordActivity).toHaveBeenCalledTimes(3);
  });
});

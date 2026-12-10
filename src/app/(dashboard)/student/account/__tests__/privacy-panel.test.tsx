import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { MINOR_CONSENT_STATEMENT, consentState } from "@/lib/student/privacy";

/**
 * Only our office ever sets `ConsentRecord.revokedAt` (`revokeConsent` in
 * /admin), so the student never withdrew anything themselves. For the parental
 * agreement it was the guardian's word, and a guardian-email request or a
 * self-tick that staff withdrew reads "withdrawn" since the gate counts it.
 */

vi.mock("@/lib/student/consent-actions", () => ({ recordParentConsent: vi.fn() }));
vi.mock("../_components/ask-parent", () => ({ AskParentForConsent: () => null }));
vi.mock("../_components/download-data", () => ({ DownloadMyData: () => null }));

const { ConsentList } = await import("../_components/privacy-panel");

const NOW = Date.UTC(2026, 11, 9, 10, 0);
const DAY = 24 * 60 * 60_000;

describe("ConsentList", () => {
  it("does not tell the student they withdrew an agreement our office withdrew", () => {
    const requestStaffWithdrew = {
      kind: "parent-for-minor",
      granted: true,
      statement: `${MINOR_CONSENT_STATEMENT} (Asked for on the demo booking sheet.)`,
      createdAt: NOW - 10 * DAY,
      revokedAt: NOW - DAY,
      grantedByUserId: null,
    };
    render(<ConsentList state={consentState([requestStaffWithdrew], NOW)} migrated />);

    const item = screen.getByText("A parent agreeing on your behalf").closest("li")!;
    expect(item).not.toHaveTextContent(/you withdrew/i);
    // The status beside the title, and the dated line under it.
    expect(within(item).getAllByText("Withdrawn")).toHaveLength(2);
  });
});

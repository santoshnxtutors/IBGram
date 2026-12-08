import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * The campaign builder offers the bodies the page found, not a list frozen in
 * the component: an enabled template written in the email centre is a choice,
 * and the go-live warning describes send-once rather than "every time".
 */
vi.mock("../../_lib/reply-actions", () => ({
  createCampaignAction: vi.fn(),
  setCampaignStateAction: vi.fn(),
}));

import { CampaignsClient } from "../CampaignsClient";

const VIEWS = [{ id: "v1", name: "Unverified tutors", surfaceLabel: "Tutors", filterCount: 1, ownerLabel: null }];

describe("CampaignsClient", () => {
  it("offers exactly the templates it is given", () => {
    render(
      <CampaignsClient
        views={VIEWS}
        templates={[
          { key: "tutor.verification_nudge", label: "Tutor — finish verification (edited in Email templates)" },
          { key: "campaign.spring", label: "Email template — Spring revision places" },
        ]}
        campaigns={[]}
      />,
    );

    const menu = screen.getByLabelText("Message");
    const offered = Array.from(menu.querySelectorAll("option")).map((option) => option.getAttribute("value"));
    expect(offered).toEqual(["", "tutor.verification_nudge", "campaign.spring"]);
    expect(screen.getByRole("option", { name: "Email template — Spring revision places" })).toBeTruthy();
  });

  it("warns that going live mails each matching person once", () => {
    render(
      <CampaignsClient
        views={VIEWS}
        templates={[]}
        campaigns={[{ id: "c1", name: "Nudge", enabled: true, dryRun: true }]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Set to"), { target: { value: "live" } });
    expect(screen.getByText(/who has not had it yet, once each/)).toBeTruthy();
    expect(screen.getByLabelText("Reason")).toBeTruthy();
  });
});

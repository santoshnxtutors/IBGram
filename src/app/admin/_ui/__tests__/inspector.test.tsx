import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * RevealField reaches a server action, which imports Prisma at module load.
 * The inspector's contract is that it HANDS A PII FIELD OFF to the existing
 * reveal flow — not that it unmasks anything itself — so a stub keeps this
 * test about the panel instead of booting a database client. The stub echoes
 * what it was handed, which is exactly what must stay masked.
 */
vi.mock("../RevealField", () => ({
  RevealField: ({ masked, field }: { masked: string; field: string }) => (
    <span data-testid={`reveal-${field}`}>{masked}</span>
  ),
}));

import { maskEmail, maskPhone } from "../../_lib/masking";
import type { InspectorRecord } from "../../_lib/inspector";
import { INSPECT_PARAM, Inspector, displayValue } from "../Inspector";

const RAW_EMAIL = "priya.menon@gmail.com";
const RAW_PHONE = "+91 98765 43210";

function record(overrides: Partial<InspectorRecord> = {}): InspectorRecord {
  return {
    surface: "leads",
    label: "Leads & messages",
    entityType: "ContactLead",
    id: "lead_1",
    title: "Priya M.",
    subtitle: "Demo request enquiry",
    fields: [
      { label: "Name", value: "Priya M.", pii: "name" },
      { label: "Status", value: "contacted" },
      { label: "Source page", value: "/ib-tutor-in-gurgaon/", mono: true },
    ],
    audit: [],
    auditTruncated: false,
    auditRestricted: false,
    related: [],
    ...overrides,
  };
}

/** What a page hands the panel: its searchParams, with `inspect` set. */
const OPEN_QUERY = { [INSPECT_PARAM]: "lead_1", q: "priya", page: "3" };

describe("Inspector", () => {
  it("renders the record's fields with their labels", () => {
    render(<Inspector record={record()} basePath="/admin/leads" query={OPEN_QUERY} />);

    expect(screen.getByRole("dialog", { name: "Priya M." })).toBeInTheDocument();
    expect(screen.getByText("Status")).toBeInTheDocument();
    expect(screen.getByText("contacted")).toBeInTheDocument();
    expect(screen.getByText("/ib-tutor-in-gurgaon/")).toBeInTheDocument();
    expect(screen.getByText("Leads & messages")).toBeInTheDocument();
  });

  it("stays shut when the URL carries no inspect param", () => {
    // The whole point of the param: the panel has no open/closed state of its
    // own, so a page that renders it unconditionally shows nothing until the
    // URL says otherwise.
    render(<Inspector record={record()} basePath="/admin/leads" query={{ q: "priya" }} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("masks a PII field and never prints the raw value", () => {
    render(
      <Inspector
        record={record({
          fields: [
            { label: "Email", value: maskEmail(RAW_EMAIL), pii: "email" },
            { label: "Phone", value: maskPhone(RAW_PHONE), pii: "phone" },
          ],
        })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );

    expect(screen.getByText(maskEmail(RAW_EMAIL))).toBeInTheDocument();
    expect(screen.queryByText(RAW_EMAIL)).not.toBeInTheDocument();
    expect(screen.queryByText(RAW_PHONE)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(RAW_EMAIL);
    expect(document.body.textContent).not.toContain("98765");

    const email = screen.getByText(maskEmail(RAW_EMAIL));
    expect(email.closest("[data-pii]")).not.toBeNull();
  });

  it("masks a PII field a caller forgot to mask", () => {
    // Defence in depth: the loader masks, and the panel masks again, so a new
    // surface that hands over a raw address cannot leak it through here.
    render(
      <Inspector
        record={record({ fields: [{ label: "Email", value: RAW_EMAIL, pii: "email" }] })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );

    expect(document.body.textContent).not.toContain(RAW_EMAIL);
    expect(screen.getByText(maskEmail(RAW_EMAIL))).toBeInTheDocument();
  });

  it("leaves a 'nothing on file' dash alone rather than masking the dash", () => {
    // maskEmail("—") returns a lone bullet, which read as "there is a value
    // here, hidden" when in fact the column is empty.
    expect(displayValue({ label: "Email", value: "—", pii: "email" })).toBe("—");
    expect(displayValue({ label: "Email", value: "", pii: "email" })).toBe("");
  });

  it("hands a revealable field to the existing reveal flow, still masked", () => {
    render(
      <Inspector
        record={record({
          fields: [
            {
              label: "Email",
              value: maskEmail(RAW_EMAIL),
              pii: "email",
              reveal: { subjectType: "lead", subjectId: "lead_1", field: "email" },
            },
          ],
        })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );

    expect(screen.getByTestId("reveal-email")).toHaveTextContent(maskEmail(RAW_EMAIL));
    expect(document.body.textContent).not.toContain(RAW_EMAIL);
  });

  it("renders an empty audit trail without crashing", () => {
    render(<Inspector record={record({ audit: [] })} basePath="/admin/leads" query={OPEN_QUERY} />);
    expect(screen.getByText("No recorded changes yet.")).toBeInTheDocument();
    // No empty <ol> left behind to render a stray hairline.
    expect(document.querySelector("ol")).toBeNull();
  });

  it("says so when the viewer may not read change history", () => {
    render(
      <Inspector
        record={record({ audit: [], auditRestricted: true })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );
    expect(screen.getByText("Change history needs the audit log capability.")).toBeInTheDocument();
  });

  it("renders an audit entry with its actor, reason and diff", () => {
    render(
      <Inspector
        record={record({
          audit: [
            {
              id: "a1",
              action: "lead.status",
              actor: "santosh",
              at: "2026-11-09T09:30:00.000Z",
              atLabel: "9 Nov 2026, 3:00 pm IST",
              reason: "Parent answered on the second attempt.",
              diff: [{ field: "status", before: "new", after: "closed" }],
            },
          ],
        })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );

    expect(screen.getByText("lead.status")).toBeInTheDocument();
    expect(screen.getByText("by santosh")).toBeInTheDocument();
    expect(screen.getByText("Parent answered on the second attempt.")).toBeInTheDocument();
    expect(screen.getByText("status")).toBeInTheDocument();
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(screen.getByText("closed")).toBeInTheDocument();
  });

  it("renders related rows, linking the ones that have a destination", () => {
    render(
      <Inspector
        record={record({
          related: [
            {
              label: "Other enquiries from this address (1)",
              items: [
                {
                  id: "lead_2",
                  title: "Priya M.",
                  detail: "closed · 2 Nov 2026, 11:04 am IST",
                  href: "/admin/leads?inspect=lead_2",
                },
                { id: "sub_1", title: "Maths HL" },
              ],
            },
          ],
        })}
        basePath="/admin/leads"
        query={OPEN_QUERY}
      />,
    );

    expect(screen.getByRole("link", { name: "Priya M." })).toHaveAttribute(
      "href",
      "/admin/leads?inspect=lead_2",
    );
    expect(screen.getByText("Maths HL")).toBeInTheDocument();
  });

  it("renders surface actions only when the page supplies them", () => {
    const { rerender } = render(
      <Inspector record={record()} basePath="/admin/leads" query={OPEN_QUERY} />,
    );
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();

    rerender(
      <Inspector
        record={record()}
        basePath="/admin/leads"
        query={OPEN_QUERY}
        actions={<button type="button">Mark as spam</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Mark as spam" })).toBeInTheDocument();
  });

  describe("the close control", () => {
    it("removes the inspect param from the href it produces, keeping the rest", () => {
      render(<Inspector record={record()} basePath="/admin/leads" query={OPEN_QUERY} />);

      const close = screen.getByRole("link", { name: "Close inspector" });
      expect(close).toHaveAttribute("href", "/admin/leads?page=3&q=priya");
      expect(close.getAttribute("href")).not.toContain(INSPECT_PARAM);
    });

    it("closes to the bare path when the inspect param is all there was", () => {
      render(
        <Inspector record={record()} basePath="/admin/leads" query={{ [INSPECT_PARAM]: "lead_1" }} />,
      );
      expect(screen.getByRole("link", { name: "Close inspector" })).toHaveAttribute(
        "href",
        "/admin/leads",
      );
    });

    it("reads the same param out of a URLSearchParams", () => {
      // Server pages hand over a plain object; a client caller may hold the
      // live URLSearchParams instead, and both must open the same panel.
      render(
        <Inspector
          record={record()}
          basePath="/admin/leads"
          query={new URLSearchParams({ [INSPECT_PARAM]: "lead_1", q: "priya" })}
        />,
      );
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Close inspector" })).toHaveAttribute(
        "href",
        "/admin/leads?q=priya",
      );
    });

    it("gives the backdrop the same destination without a second tab stop", () => {
      const { container } = render(
        <Inspector record={record()} basePath="/admin/leads" query={OPEN_QUERY} />,
      );
      // The portal renders into body, not the container.
      expect(container.firstChild).toBeNull();

      const backdrop = document.querySelector<HTMLAnchorElement>('.ac-overlay a[aria-hidden="true"]');
      expect(backdrop).not.toBeNull();
      expect(backdrop).toHaveAttribute("href", "/admin/leads?page=3&q=priya");
      expect(backdrop).toHaveAttribute("tabindex", "-1");
    });
  });

  it("explains itself when the id in the URL could not be loaded", () => {
    render(<Inspector record={null} basePath="/admin/leads" query={OPEN_QUERY} />);

    const panel = screen.getByRole("dialog");
    expect(within(panel).getByText(/could not be loaded/)).toBeInTheDocument();
    // Still closable, or the panel becomes a trap.
    expect(screen.getByRole("link", { name: "Close inspector" })).toBeInTheDocument();
  });

  it("portals into body with the token class, so the panel is not transparent", () => {
    render(<Inspector record={record()} basePath="/admin/leads" query={OPEN_QUERY} />);
    const overlay = document.querySelector(".ac-overlay");
    expect(overlay?.parentElement).toBe(document.body);
    expect(screen.getByRole("dialog")).toHaveAttribute("data-inspect-id", "lead_1");
  });
});

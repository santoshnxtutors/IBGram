// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { demoConfirmedEmail, demoRequestedStudentEmail, demoRequestedTutorEmail } from "../emails";

/**
 * The demo mails carry one party's words to the other: the student's name,
 * subject and notes to the tutor, and the tutor's name back. They went into the
 * HTML raw, so a student could plant a live look-alike link in a tutor's inbox,
 * sent from IB Gram's own domain.
 */

// The real layout reads the backend env; only the body is under test here.
vi.mock("../mail", () => ({ emailLayout: (_title: string, body: string) => body }));

const link = (label: string) => `<a href="https://evil.example/">${label}</a>`;
const asText = (label: string) => `&lt;a href=&quot;https://evil.example/&quot;&gt;${label}&lt;/a&gt;`;
const LIVE_LINK = '<a href="https://evil.example/';
const when = new Date("2099-03-02T10:30:00.000Z");

describe("demoRequestedTutorEmail", () => {
  const email = (over: Partial<Parameters<typeof demoRequestedTutorEmail>[0]> = {}) =>
    demoRequestedTutorEmail({
      tutorName: "Priya Rao",
      studentName: link("name"),
      subject: link("subject"),
      scheduledAt: when,
      notes: link("notes"),
      dashboardUrl: "https://www.ibgram.com/tutor/",
      ...over,
    });

  it("shows the student's name, subject and notes as text, not as live links", () => {
    const { html } = email();
    expect(html).not.toContain(LIVE_LINK);
    for (const field of ["name", "subject", "notes"]) expect(html, field).toContain(asText(field));
  });

  it("leaves the subject line and the plain-text part as typed", () => {
    const { subject, text } = email({ studentName: "A & B", notes: "x<y" });
    expect(subject).toBe("New demo request from A & B");
    expect(text).toContain("x<y");
  });
});

describe("demoRequestedStudentEmail", () => {
  it("shows the tutor's display name and the subject as text", () => {
    const { html } = demoRequestedStudentEmail({
      studentName: "Aarav Shah",
      tutorName: link("name"),
      subject: link("subject"),
      scheduledAt: when,
      dashboardUrl: "https://www.ibgram.com/student/",
    });
    expect(html).not.toContain(LIVE_LINK);
    expect(html).toContain(asText("name"));
    expect(html).toContain(asText("subject"));
  });
});

describe("demoConfirmedEmail", () => {
  it("shows the other party's name and the subject as text for both sides", () => {
    for (const viewerRole of ["student", "tutor"] as const) {
      const { html } = demoConfirmedEmail({
        recipientName: "Aarav Shah",
        otherPartyName: link("name"),
        viewerRole,
        subject: link("subject"),
        scheduledAt: when,
        meetLink: null,
        dashboardUrl: "https://www.ibgram.com/student/",
      });
      expect(html, viewerRole).not.toContain(LIVE_LINK);
      expect(html, viewerRole).toContain(asText("name"));
      expect(html, viewerRole).toContain(asText("subject"));
    }
  });
});

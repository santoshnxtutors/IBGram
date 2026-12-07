import { describe, expect, it } from "vitest";
import {
  chatUnlockedEmail,
  demoScheduledEmail,
  newMessageEmail,
  studentCredentialsEmail,
  tutorCredentialsEmail,
} from "@/lib/emails";

/**
 * Text one person typed, mailed to the other person, arrives as text.
 *
 * The app shows a chat message as escaped text, so `<a href=...>Join the class</a>`
 * reads literally there. The email put it into the HTML raw: the same message
 * became a live look-alike join link in a mail sent from IB Gram's own domain.
 */
const link = (label: string) => `<a href="https://evil.example/">${label}</a>`;
const asText = (label: string) => `&lt;a href=&quot;https://evil.example/&quot;&gt;${label}&lt;/a&gt;`;
const LIVE_LINK = '<a href="https://evil.example/';

describe("newMessageEmail", () => {
  const email = (over: Partial<Parameters<typeof newMessageEmail>[0]> = {}) =>
    newMessageEmail({
      recipientName: "Aarav Shah",
      senderName: "Priya Rao",
      senderRole: "tutor",
      preview: "Could we move Thursday to 5pm?",
      threadUrl: "https://www.ibgram.com/student/messages/?c=c1",
      ...over,
    });

  it("shows a message written as HTML as text, not as a live link", () => {
    const { html } = email({ preview: link("Join the class") });
    expect(html).not.toContain(LIVE_LINK);
    expect(html).toContain(asText("Join the class"));
  });

  it("escapes the sender's name in the heading and in the body", () => {
    const { html } = email({ senderName: link("Priya") });
    expect(html).not.toContain(LIVE_LINK);
    expect(html).toContain(`New message from ${asText("Priya")}`);
    expect(html).toContain(`<strong>${asText("Priya")}</strong>`);
  });

  it("keeps maths written with < and > readable instead of swallowing it as a tag", () => {
    expect(email({ preview: "x<y or y>x" }).html).toContain("x&lt;y or y&gt;x");
  });

  it("leaves the subject line and the plain-text part as typed", () => {
    const { subject, text } = email({ senderName: "A & B", preview: "x<y" });
    expect(subject).toBe("New message from A & B");
    expect(text).toContain("x<y");
  });
});

describe("demoScheduledEmail", () => {
  it("escapes the other party's name and the subject for both sides", () => {
    for (const viewerRole of ["student", "tutor"] as const) {
      const { html } = demoScheduledEmail({
        recipientName: "Aarav Shah",
        otherPartyName: link("name"),
        viewerRole,
        subject: link("subject"),
        scheduledAt: new Date("2099-03-02T10:30:00.000Z"),
        meetLink: null,
      });
      expect(html, viewerRole).not.toContain(LIVE_LINK);
      expect(html, viewerRole).toContain(asText("name"));
      expect(html, viewerRole).toContain(asText("subject"));
    }
  });
});

describe("chatUnlockedEmail", () => {
  it("escapes the other party's name for both sides", () => {
    for (const viewerRole of ["student", "tutor"] as const) {
      const { html } = chatUnlockedEmail({
        recipientName: "Aarav Shah",
        otherPartyName: link("name"),
        viewerRole,
        amount: "₹12,000",
      });
      expect(html, viewerRole).not.toContain(LIVE_LINK);
      expect(html, viewerRole).toContain(asText("name"));
    }
  });
});

describe("the credentials emails", () => {
  /**
   * A generated password may hold "&". Put into HTML raw, "Ab&ltx" renders as
   * "Ab<x" — the email then shows a password that does not work. Escaped in the
   * HTML, raw in the text part, where it is copied from as-is.
   */
  const password = "Ab&lt9x<Q";

  it.each([
    ["tutor", tutorCredentialsEmail],
    ["student", studentCredentialsEmail],
  ])("shows the %s's password exactly as issued", (_who, build) => {
    const email = build({ name: "Asha Rao", email: "asha@example.com", password });
    expect(email.html).toContain("Ab&amp;lt9x&lt;Q");
    expect(email.html).not.toContain(`>${password}<`);
    expect(email.text).toContain(`Password: ${password}`);
  });
});

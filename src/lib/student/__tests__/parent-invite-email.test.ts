import { describe, expect, it } from "vitest";

import { parentInviteEmail } from "../parent-invite-email";

/**
 * The student's name goes to an address the student types, so it is the one
 * field in this email an attacker fully controls. Escaped in the HTML, raw in
 * the subject and text (which are not HTML, and would otherwise show "&lt;").
 */
describe("parentInviteEmail", () => {
  const hostile = '<a href="https://evil.example/">Accept</a>';
  const email = parentInviteEmail({
    link: "https://www.ibgram.com/family/accept/t/",
    studentName: hostile,
    sharesChat: false,
  });

  it("never turns the student's name into live HTML", () => {
    expect(email.html).not.toContain('<a href="https://evil.example/');
    expect(email.html).toContain("&lt;a href=&quot;https://evil.example/&quot;&gt;Accept&lt;/a&gt;");
  });

  it("keeps the name readable in the subject and the plain-text part", () => {
    expect(email.subject).toContain(hostile);
    expect(email.text).toContain(hostile);
  });

  it("still carries the real accept link", () => {
    expect(email.html).toContain('href="https://www.ibgram.com/family/accept/t/"');
  });
});

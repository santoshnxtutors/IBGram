import { describe, expect, it } from "vitest";
import { endedMail, inviteMail, inviteWhatsApp, longDate, orgCodeMail, orgRejectedMail, renewalWarningMail, renewedUntil } from "../licence-mail";

const invite = { teacher: "Ms <Rao>", licence: "Tutor licence", course: "MYP 5 Extended Mathematics", email: "aarav@example.com", link: "https://www.ibgram.com/join/abc/", until: "5 January 2027" };

describe("licence emails", () => {
  it("invites with numbered steps, the link's end date, the email to use and a do-not-share line", () => {
    const m = inviteMail(invite);
    expect(m.subject).toBe("Ms <Rao> has given you a login for MYP 5 Extended Mathematics");
    expect(m.text).toMatch(/1\. Open your private link \(works until 5 January 2027\): https:\/\/www\.ibgram\.com\/join\/abc\//);
    expect(m.text).toMatch(/2\. Sign in, or create a free account, with this email: aarav@example\.com/);
    expect(m.text).toMatch(/Please do not share this link/);
    expect(m.html).toContain("Ms &lt;Rao&gt;");
    expect(m.html).not.toContain("<Rao>");
    expect(inviteWhatsApp(invite).split("\n")).toHaveLength(5);
  });

  it("warns before the end and says renewing early loses no days", () => {
    const r = { owner: "Priya", licence: "MYP 5 Extended Mathematics", plan: "Tutor", until: "17 December 2027", learners: 12, link: "https://x/licences/1/" };
    expect(renewalWarningMail(r).text).toMatch(/12 learners will lose access/);
    expect(renewalWarningMail(r).text).toMatch(/lose no days/);
    expect(endedMail(r).subject).toBe("Your MYP 5 Extended Mathematics licence has ended");
  });

  it("formats dates the same everywhere, and escapes what applicants typed", () => {
    expect(longDate(new Date(Date.UTC(2027, 0, 5)))).toBe("5 January 2027");
    expect(orgCodeMail({ org: "A&B School", code: "123456" }).html).toContain("A&amp;B School");
    expect(orgRejectedMail({ org: "X", note: "<b>blurry</b>", link: "https://x" }).html).toContain("&lt;b&gt;blurry");
  });

  it("extends from the current end, or from today once it has passed", () => {
    const now = new Date(Date.UTC(2027, 0, 1));
    expect(renewedUntil(new Date(Date.UTC(2027, 0, 11)), 365, now).toISOString().slice(0, 10)).toBe("2028-01-11");
    expect(renewedUntil(new Date(Date.UTC(2026, 11, 1)), 365, now).toISOString().slice(0, 10)).toBe("2028-01-01");
  });
});

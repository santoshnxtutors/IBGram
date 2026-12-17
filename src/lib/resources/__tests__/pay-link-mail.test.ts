import { describe, expect, it } from "vitest";

import { builtInTemplate } from "@/lib/notifications/templates";

import { payPaidMail, payRequestMail, payRequestMessage } from "../pay-link-mail";

const req = {
  student: "Aarav",
  parent: "Mum",
  course: "MYP 5 Extended Mathematics",
  access: "1 year",
  message: "My teacher <b>recommended</b> it",
  until: "24 December 2026",
  link: "https://www.ibgram.com/pay/abc/",
};

describe("pay link emails", () => {
  it("asks the parent with the link, its end date, no-account and the global methods", () => {
    const m = payRequestMail(req);
    expect(m.subject).toBe("Aarav is asking you to pay for MYP 5 Extended Mathematics");
    expect(m.text).toContain("Pay here (link works until 24 December 2026): https://www.ibgram.com/pay/abc/");
    expect(m.text).toMatch(/do not need an account/);
    expect(m.text).toMatch(/any country/);
    expect(m.text).toMatch(/nothing is charged unless you pay/);
    expect(m.html).toContain("&lt;b&gt;recommended");
    expect(m.html).not.toContain("<b>recommended");
  });

  it("gives the same request as one message for WhatsApp or any app", () => {
    const text = payRequestMessage(req);
    expect(text).toContain(req.link);
    expect(text.startsWith("Hi Mum,")).toBe(true);
    expect(payRequestMessage({ ...req, parent: null, message: null }).startsWith("Hi, could you pay")).toBe(true);
  });

  it("tells the student who paid, or 'Your parent' when no name was given", () => {
    expect(payPaidMail({ student: "Aarav", payer: "Neha Shah", course: "MYP 5", link: "https://x" }).subject).toBe("Neha Shah paid for MYP 5: it is open");
    expect(payPaidMail({ student: "Aarav", payer: null, course: "MYP 5", link: "https://x" }).subject).toBe("Your parent paid for MYP 5: it is open");
  });

  it("is registered as editable built-in templates", () => {
    expect(builtInTemplate("resources.pay.request")?.render({ student: "Aarav", course: "X", ctaHref: "https://l" }).text).toContain("https://l");
    expect(builtInTemplate("resources.pay.paid")).not.toBeNull();
  });
});

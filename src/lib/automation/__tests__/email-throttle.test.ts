import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The automation email: a campaign mails each address once, and an edited
 * `EmailTemplate` row is what goes out.
 *
 * Before: a campaign is a schedule rule, every sweep re-matched the same
 * people, and the email action passed no throttle, so an hourly campaign
 * re-mailed its whole audience every hour until the 15-a-day cap stopped it.
 * And the body was one of six strings in code, whatever the email centre said.
 */

const db = vi.hoisted(() => ({
  tutor: { findUnique: vi.fn(async () => ({ email: "Priya@Example.com", displayName: "Priya Menon" })) },
  outboundMessage: { findFirst: vi.fn() },
  emailSuppression: { findFirst: vi.fn() },
  emailTemplate: { findFirst: vi.fn() },
  auditLog: { create: vi.fn(async () => ({ id: "audit-1" })) },
}));

const sendGuardedEmail = vi.hoisted(() =>
  vi.fn<(email: Record<string, unknown>) => Promise<Record<string, unknown>>>(async () => ({
    ok: true,
    status: "sent",
    messageId: "m1",
  })),
);

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn() }));
vi.mock("@/lib/leads/routing", () => ({ pickOwner: vi.fn() }));

const { runAction } = await import("../actions");
const { SEND_ONCE, parseRule } = await import("../types");
import type { Action, RunContext } from "../types";

const NOW = new Date("2026-11-30T09:00:00.000Z");

function ctx(): RunContext {
  return {
    ruleId: "rule-1",
    subjectType: "Tutor",
    subjectId: "tutor-1",
    subject: { id: "tutor-1" },
    dryRun: false,
    hop: 0,
    parentRunId: null,
    now: NOW,
  };
}

const email = (extra: Partial<Extract<Action, { type: "email" }>> = {}): Action => ({
  type: "email",
  to: "subject",
  templateKey: "tutor.verification_nudge",
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.outboundMessage.findFirst.mockResolvedValue(null);
  db.emailSuppression.findFirst.mockResolvedValue(null);
  db.emailTemplate.findFirst.mockResolvedValue(null);
});

describe("a throttled email action", () => {
  it("skips an address this rule already emailed, without writing an outbound row", async () => {
    db.outboundMessage.findFirst.mockResolvedValue({ createdAt: new Date("2026-10-01T09:00:00.000Z") });

    const step = await runAction(email({ throttleMinutes: SEND_ONCE }), ctx());

    expect(step.status).toBe("skipped");
    expect(step.detail).toContain("sends to each address once");
    expect(sendGuardedEmail).not.toHaveBeenCalled();
    // Matched on the normalised address, per rule, and on attempts that
    // count: a throttled or failed send is tried again, and so is one the
    // email kill switch refused (`suppressed`), once the switch is off.
    expect(db.outboundMessage.findFirst.mock.calls[0][0].where).toEqual({
      ruleId: "rule-1",
      channel: "email",
      toRef: "priya@example.com",
      status: { in: ["sent", "bounced", "complained", "queued"] },
    });
  });

  it("skips an address on the suppression list without writing an outbound row", async () => {
    db.emailSuppression.findFirst.mockResolvedValue({ id: "sup-1" });

    const step = await runAction(email({ throttleMinutes: SEND_ONCE }), ctx());

    expect(step.status).toBe("skipped");
    expect(step.detail).toContain("suppression list");
    expect(db.emailSuppression.findFirst.mock.calls[0][0].where).toEqual({ address: "priya@example.com", releasedAt: null });
    expect(sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("sends once the gap has passed, and hands the gap to the guard as a backstop", async () => {
    db.outboundMessage.findFirst.mockResolvedValue({ createdAt: new Date("2026-11-30T07:00:00.000Z") });

    const step = await runAction(email({ throttleMinutes: 60 }), ctx());

    expect(step.status).toBe("done");
    expect(sendGuardedEmail.mock.calls[0][0]).toMatchObject({ ruleId: "rule-1", throttleMinutes: 60 });
  });

  it("reads nothing first when the action has no throttle", async () => {
    await runAction(email(), ctx());
    expect(db.outboundMessage.findFirst).not.toHaveBeenCalled();
    expect(sendGuardedEmail.mock.calls[0][0]).toMatchObject({ throttleMinutes: 0 });
  });

  it("reports the guard's own rule-throttle refusal as a skip, not a failure", async () => {
    sendGuardedEmail.mockResolvedValueOnce({ ok: false, status: "throttled", refusal: "rule-throttle", detail: "sent 3 min ago" });
    const step = await runAction(email({ throttleMinutes: SEND_ONCE }), ctx());
    expect(step.status).toBe("skipped");
  });
});

describe("the email body", () => {
  it("is the enabled EmailTemplate row when there is one", async () => {
    db.emailTemplate.findFirst.mockResolvedValue({
      subject: "Hello {{name}}, one step left",
      bodyHtml: "<p>Dear {{name}}, finish verification.</p>",
      bodyText: "Dear {{name}}, finish verification.",
    });

    const step = await runAction(email(), ctx());

    expect(step.status).toBe("done");
    const sent = sendGuardedEmail.mock.calls[0][0];
    expect(sent.subject).toBe("Hello Priya Menon, one step left");
    expect(String(sent.text)).toContain("Dear Priya Menon");
  });

  it("can be a template that exists only as a row", async () => {
    db.emailTemplate.findFirst.mockResolvedValue({
      subject: "Spring revision places",
      bodyHtml: "<p>Places are open, {{name}}.</p>",
      bodyText: "Places are open, {{name}}.",
    });

    const step = await runAction(email({ templateKey: "campaign.spring-revision" }), ctx());

    expect(step.status).toBe("done");
    expect(sendGuardedEmail.mock.calls[0][0]).toMatchObject({ templateKey: "campaign.spring-revision", subject: "Spring revision places" });
  });

  it("is the built-in when there is no row, and a failure naming both when neither exists", async () => {
    await expect(runAction(email(), ctx())).resolves.toMatchObject({ status: "done" });

    const step = await runAction(email({ templateKey: "nothing.here" }), ctx());
    expect(step.status).toBe("failed");
    expect(step.error).toContain("no enabled template row and no built-in body");
  });
});

describe("parseRule on a campaign", () => {
  const row = (trigger: unknown) => ({
    id: "rule-1",
    name: "Spring campaign",
    trigger,
    conditions: {},
    actions: [{ type: "email", to: "subject", templateKey: "review.request" }],
    enabled: true,
    dryRun: false,
    hourlyCeiling: 100,
  });

  it("gives a campaign's email the send-once throttle, stored or not", () => {
    const parsed = parseRule(row({ kind: "schedule", everyMinutes: 60, subject: "Tutor", viewId: "view-1" }));
    expect(parsed?.actions[0]).toMatchObject({ type: "email", throttleMinutes: SEND_ONCE });
  });

  it("leaves an ordinary schedule rule's email alone", () => {
    const parsed = parseRule(row({ kind: "schedule", everyMinutes: 60, subject: "Tutor" }));
    expect(parsed?.actions[0]).not.toHaveProperty("throttleMinutes");
  });
});

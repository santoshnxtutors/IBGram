import { existsSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The button in an automation email opens a page that exists.
 *
 * The demo reminder, the low-balance nudge and the review request linked to
 * /student/demos, /student/packages and /student/reviews. No such pages exist,
 * so a family who tapped the email's only button got a 404 — and sending that
 * email is all those three starter rules do.
 *
 * The executor and the email body are both real here: what is checked is every
 * link in the text that would reach the inbox, against the page files the
 * dashboard actually has.
 */

const db = vi.hoisted(() => {
  // A DemoBooking and a TuitionPackage both name the student by `studentId`;
  // the address itself is on the student's User row.
  const studentSubject = { findUnique: vi.fn(async () => ({ studentId: "user-1" })) };
  return {
    demoBooking: studentSubject,
    tuitionPackage: studentSubject,
    tutor: { findUnique: vi.fn(async () => ({ email: "priya@example.com", displayName: "Priya Menon" })) },
    user: {
      findUnique: vi.fn(async () => ({ email: "family@example.com", firstName: "Asha", lastName: "Verma" })),
    },
    auditLog: { create: vi.fn(async () => ({ id: "audit-1" })) },
    // No edited rows: these assertions are about the built-in bodies.
    emailTemplate: { findFirst: vi.fn(async () => null) },
  };
});

const sendGuardedEmail = vi.hoisted(() =>
  vi.fn<(email: { text: string }) => Promise<{ ok: boolean }>>(async () => ({ ok: true })),
);

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail }));
vi.mock("@/lib/notify", () => ({ raiseNotification: vi.fn() }));
vi.mock("@/lib/leads/routing", () => ({ pickOwner: vi.fn() }));

const { runAction } = await import("../actions");
import type { RunContext } from "../types";

function ctx(subjectType: RunContext["subjectType"]): RunContext {
  return {
    ruleId: "rule-1",
    subjectType,
    subjectId: "subject-1",
    subject: { id: "subject-1" },
    dryRun: false,
    hop: 0,
    parentRunId: null,
    now: new Date("2026-11-30T09:00:00.000Z"),
  };
}

/** Every page these emails can point at sits in the `(dashboard)` route group. */
const DASHBOARD = path.join(__dirname, "..", "..", "..", "app", "(dashboard)");
const pageFileFor = (pathname: string) => path.join(DASHBOARD, ...pathname.split("/").filter(Boolean), "page.tsx");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the button in an automation email", () => {
  it.each([
    // Demos are listed, and reviews left, on Classes. Packages are on Payments.
    ["demo.reminder", "DemoBooking", "/student/schedule/"],
    ["package.low_balance", "TuitionPackage", "/student/payments/"],
    ["review.request", "DemoBooking", "/student/schedule/"],
    ["tutor.verification_nudge", "Tutor", "/tutor/profile"],
  ] as const)("%s opens a page that exists", async (templateKey, subjectType, page) => {
    const step = await runAction({ type: "email", to: "subject", templateKey }, ctx(subjectType));
    expect(step.status, step.error).toBe("done");

    const { text } = sendGuardedEmail.mock.calls[0]![0];
    const linked = (text.match(/https?:\/\/\S+/g) ?? []).map((link) => new URL(link).pathname);

    expect(linked).toEqual([page]);
    expect(existsSync(pageFileFor(page)), `${page} has no page behind it, so the button is a 404`).toBe(true);
  });
});

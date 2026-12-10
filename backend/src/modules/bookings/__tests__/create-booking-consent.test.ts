// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `createBooking`'s under-18 gate, through the real read in `minorConsentFor`.
 *
 * The rule (`minor-consent.ts`) counts a grant only when it names who put it
 * on record (`grantedByUserId`). The rows come from a Prisma `select`, so a
 * select that leaves that column out hands the rule grants with no grantor,
 * and a parent who agreed after a refusal stays refused. The mock below
 * returns only the selected columns, as Prisma does.
 */

const db = {
  tutor: { findFirst: vi.fn() },
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  userBlock: { findUnique: vi.fn() },
  demoBooking: { create: vi.fn() },
  demoRequest: { create: vi.fn() },
  $transaction: vi.fn(),
};

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://www.ibgram.com/" }) }));
vi.mock("../../../lib/mail", () => ({ sendMail: vi.fn(async () => true), emailLayout: (_title: string, body: string) => body }));
vi.mock("../../../lib/google-calendar", () => ({ createDemoMeeting: vi.fn(), cancelDemoMeeting: vi.fn() }));

const { createBooking } = await import("../bookings.service");

const NOW = new Date("2026-12-09T10:00:00.000Z");
const STUDENT = "student-1";
const INPUT = { tutorId: "tutor-row-1", subject: "IB Physics HL", scheduledAt: "2026-12-20T10:30:00.000Z" };

const parentAgreed = (day: number) => ({
  granted: true,
  revokedAt: null,
  createdAt: new Date(Date.UTC(2026, 10, day, 10)),
  grantedByUserId: "parent-1",
});
const staffRefused = (day: number) => ({
  granted: false,
  revokedAt: null,
  createdAt: new Date(Date.UTC(2026, 10, day, 10)),
  grantedByUserId: "staff-1",
});

/** The consent rows on the student's account, whole; the mock hands back only what was selected. */
let rows: Array<Record<string, unknown>> = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db.tutor.findFirst.mockResolvedValue({ userId: "tutor-user-1", displayName: "Priya Menon", slug: "priya-menon" });
  // Fourteen on NOW.
  db.studentProfile.findUnique.mockResolvedValue({ dateOfBirth: new Date("2012-05-01T00:00:00.000Z") });
  db.consentRecord.findMany.mockImplementation(async ({ select }: { select: Record<string, boolean> }) =>
    rows.map((row) => Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]))),
  );
  db.userBlock.findUnique.mockResolvedValue(null);
  db.demoBooking.create.mockResolvedValue({
    id: "demo-1",
    subject: INPUT.subject,
    scheduledAt: new Date(INPUT.scheduledAt),
    status: "requested",
    notes: null,
    meetLink: null,
    studentId: STUDENT,
    tutorId: "tutor-user-1",
    createdAt: NOW,
    student: { id: STUDENT, firstName: "Aarav", lastName: "Shah", email: "aarav@example.com", avatarUrl: null },
    tutor: { id: "tutor-user-1", firstName: "Priya", lastName: "Menon", email: "priya@example.com", avatarUrl: null },
  });
  db.demoRequest.create.mockResolvedValue({ id: "ask-1" });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => unknown) => work(db));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createBooking: an under-18 student's parental agreement", () => {
  it("books once a linked parent agrees after staff recorded a refusal", async () => {
    rows = [parentAgreed(5), staffRefused(1)];

    const result = await createBooking(STUDENT, INPUT);

    expect(result.booking).not.toBeNull();
    expect(db.consentRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: STUDENT, kind: "parent-for-minor" } }),
    );
  });

  it("refuses, writing nothing, when the refusal is the newer row", async () => {
    rows = [parentAgreed(1), staffRefused(5)];

    await expect(createBooking(STUDENT, INPUT)).rejects.toMatchObject({ statusCode: 403, code: "CONSENT_REFUSED" });
    expect(db.demoBooking.create).not.toHaveBeenCalled();
    expect(db.demoRequest.create).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two dashboard reads write on render: opening the tutors page stamps each new
 * pitch "viewed" (the tutor sees "first opened"), and opening Messages marks
 * the support replies read. Both record the family's own attention, so neither
 * runs while staff view the dashboard as them — a read-only view must not
 * clear a student's unread replies or tell a tutor their pitch was seen.
 */

const h = vi.hoisted(() => ({
  viewing: vi.fn(async () => false),
  db: {
    tutorProposal: { findMany: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
    thread: { findMany: vi.fn() },
    message: { count: vi.fn(), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 2 })) },
  },
}));

vi.mock("@/lib/db", () => ({ prisma: h.db, default: h.db }));
vi.mock("@/lib/auth/server", () => ({ isViewingAs: h.viewing }));

const { loadProposalInbox } = await import("../proposal-inbox");
const { loadStudentSupport } = await import("../support-loader");

const NOW = new Date("2026-12-08T10:00:00Z");
const PAST = new Date("2026-12-01T10:00:00Z");

const pitch = {
  id: "p-1",
  requestId: "r-1",
  tutorId: "t-1",
  state: "sent",
  declineReason: null,
  pitch: "I would start with the IA criteria.",
  rate: null,
  currency: "INR",
  slots: [new Date("2026-12-10T11:00:00Z")],
  sentAt: PAST,
  viewedAt: null,
  repliedAt: null,
  closedAt: null,
  tutor: { displayName: "Priya Menon", userId: "u-t-1" },
  request: {
    id: "r-1",
    studentId: "u-s-1",
    status: "open",
    subjectName: "Maths AA HL",
    subjectSlug: "maths-aa-hl",
    curriculum: "IB",
    grade: "DP Year 1",
    mode: "online",
    urgency: "flexible",
    citySlug: null,
    cityName: null,
    areaName: null,
    budgetBand: null,
    createdAt: PAST,
  },
};

const supportThread = {
  id: "th-1",
  kind: "support",
  subject: "Payment question",
  status: "active",
  createdAt: PAST,
  lastMessageAt: PAST,
  firstStaffReplyAt: PAST,
  participants: [
    { userId: "u-s-1", role: "student", invisible: false, leftAt: null, user: { firstName: "Asha", lastName: "Rao" } },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.viewing.mockResolvedValue(false);
  h.db.tutorProposal.findMany.mockResolvedValue([pitch]);
  h.db.thread.findMany.mockResolvedValue([supportThread]);
  h.db.message.count.mockResolvedValue(2);
});

describe("render-time stamps under view-as", () => {
  it("the family opening their tutors page stamps a new pitch viewed", async () => {
    await loadProposalInbox("u-s-1", NOW);
    expect(h.db.tutorProposal.updateMany).toHaveBeenCalledTimes(1);
  });

  it("staff viewing as the family leave the pitch unopened, and show it as the family has it", async () => {
    h.viewing.mockResolvedValue(true);
    const inbox = await loadProposalInbox("u-s-1", NOW);

    expect(h.db.tutorProposal.updateMany).not.toHaveBeenCalled();
    if (inbox.state !== "ready") throw new Error("expected a ready inbox");
    expect(inbox.proposals[0]!.state).toBe("sent");
  });

  it("the student opening Messages marks the support replies read", async () => {
    const support = await loadStudentSupport({ userId: "u-s-1", accountType: "student" }, NOW);
    expect(support.support?.arrived).toBe(2);
    expect(h.db.message.updateMany).toHaveBeenCalledTimes(1);
  });

  it("staff viewing as the student leave the replies unread", async () => {
    h.viewing.mockResolvedValue(true);
    const support = await loadStudentSupport({ userId: "u-s-1", accountType: "student" }, NOW);

    expect(support.support?.arrived).toBe(2);
    expect(h.db.message.updateMany).not.toHaveBeenCalled();
  });
});

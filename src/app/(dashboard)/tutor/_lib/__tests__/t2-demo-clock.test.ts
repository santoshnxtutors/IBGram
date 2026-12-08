import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The demo response clock (gap 126): every answer to a family's waiting ask
 * stamps `DemoBooking.answeredAt` once, for the reply-speed median — and
 * nothing is stamped before the column exists or for an ask that was not
 * waiting on the tutor.
 */

const db = vi.hoisted(() => ({
  demoBooking: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  teachingSession: { updateMany: vi.fn() },
  $transaction: vi.fn(),
}));
const h = vi.hoisted(() => ({ tutorContext: vi.fn(), columnReady: vi.fn(), fetch: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: h.columnReady }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ toString: () => "session=abc" })) }));
vi.mock("../t2-data", () => ({ tutorContext: h.tutorContext, myProposals: vi.fn(), requestInMyFeed: vi.fn() }));
vi.mock("@/lib/studio/demo-booking", () => ({ attachDemoSession: vi.fn(), announceDemo: vi.fn(), DEMO_MINUTES: 60 }));
vi.stubGlobal("fetch", h.fetch);

const { answerDemoAction } = await import("../t2-actions");

const REQUESTED = {
  id: "demo-1",
  status: "requested",
  subject: "IB Physics HL",
  studentId: "student-1",
  scheduledAt: new Date("2099-03-02T10:30:00.000Z"),
  notes: null,
  meetLink: null,
};

function form(entries: Record<string, string>) {
  const data = new FormData();
  data.set("bookingId", "demo-1");
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const stamps = () =>
  db.demoBooking.updateMany.mock.calls.map(([args]) => args).filter((args) => "answeredAt" in args.data);

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorContext.mockResolvedValue({ tutorId: "tutor-row-1", userId: "tutor-user-1", displayName: "Priya" });
  h.columnReady.mockResolvedValue(true);
  h.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  db.demoBooking.findFirst.mockResolvedValue(REQUESTED);
  db.demoBooking.updateMany.mockResolvedValue({ count: 1 });
  db.demoBooking.create.mockResolvedValue({ id: "demo-2" });
  db.teachingSession.updateMany.mockResolvedValue({ count: 0 });
  db.$transaction.mockImplementation(async (work: unknown) => Promise.all(work as unknown[]));
});

describe("answerDemoAction: the response clock", () => {
  it("stops the clock when a waiting ask is declined, once, and only for the tutor's own ask", async () => {
    expect(await answerDemoAction(form({ choice: "decline", reason: "I am fully booked that week, sorry." }))).toMatchObject({ ok: true });

    expect(stamps()).toHaveLength(1);
    const [stamp] = stamps();
    expect(stamp.where).toEqual({ id: "demo-1", tutorId: "tutor-user-1", answeredAt: null, rescheduledFromId: null });
    expect(stamp.data.answeredAt).toBeInstanceOf(Date);
  });

  it("stops it when the tutor offers another time", async () => {
    expect(await answerDemoAction(form({ choice: "propose", at: "2099-03-09T10:30:00.000Z" }))).toMatchObject({ ok: true });
    expect(stamps()).toHaveLength(1);
  });

  it("starts no clock for a demo the desk had already confirmed", async () => {
    db.demoBooking.findFirst.mockResolvedValue({ ...REQUESTED, status: "confirmed" });
    await answerDemoAction(form({ choice: "propose", at: "2099-03-09T10:30:00.000Z" }));
    await answerDemoAction(form({ choice: "accept" }));
    expect(stamps()).toEqual([]);
  });

  it("stamps nothing before the column exists, and the answer still goes through", async () => {
    h.columnReady.mockResolvedValue(false);
    expect(await answerDemoAction(form({ choice: "decline", reason: "I am fully booked that week, sorry." }))).toMatchObject({ ok: true });
    expect(stamps()).toEqual([]);
  });

  it("keeps a recorded answer when the stamp itself fails", async () => {
    db.demoBooking.updateMany.mockImplementation(async (args: { data: Record<string, unknown> }) => {
      if ("answeredAt" in args.data) throw new Error("connection reset");
      return { count: 1 };
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await answerDemoAction(form({ choice: "decline", reason: "I am fully booked that week, sorry." }))).toMatchObject({ ok: true });
    quiet.mockRestore();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Raising a query on an earnings line must leave its own answer on screen.
 *
 * The action used to revalidate `/tutor/earnings` as well as `/tutor/messages`.
 * Nothing on the earnings page reads threads, so that bought nothing — and
 * re-rendering the force-dynamic page under its loading boundary re-mounted the
 * row's form, which threw away the "Sent to finance" result. Found by the E2E
 * run: the thread was created, the tutor was told nothing, and the natural next
 * move is to send it again.
 */

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  currentTutor: vi.fn(),
  db: {
    teachingSession: { findFirst: vi.fn() },
    payment: { findFirst: vi.fn() },
    payout: { findFirst: vi.fn() },
    tutor: { findFirst: vi.fn() },
    thread: { findFirst: vi.fn(), create: vi.fn() },
    message: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/lib/db", () => ({ prisma: h.db }));
vi.mock("../t4-data", () => ({
  currentTutor: h.currentTutor,
  isMissingSchema: () => false,
  // A payment row, not a session delivery: no `sess_` prefix.
  sessionIdFromTxn: () => null,
}));

const { raiseDisputeAction } = await import("../t4-actions");

function form(): FormData {
  const data = new FormData();
  data.set("rowId", "pay_1");
  data.set("summary", "The fee looks higher than the rate shown");
  data.set("detail", "The rate on this line reads differently from my last statement.");
  data.set("gross", "₹20,000.00");
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.currentTutor.mockResolvedValue({ tutorId: "tutor_1" });
  h.db.payment.findFirst.mockResolvedValue({ id: "pay_1" });
  h.db.tutor.findFirst.mockResolvedValue({ userId: "user_tutor" });
  h.db.thread.findFirst.mockResolvedValue(null);
  h.db.thread.create.mockResolvedValue({ id: "thread_new" });
  h.db.message.create.mockResolvedValue({ id: "message_1" });
  h.db.$transaction.mockImplementation(async (run: (tx: typeof h.db) => Promise<unknown>) => run(h.db));
});

describe("raiseDisputeAction", () => {
  it("opens the thread and answers in place", async () => {
    const result = await raiseDisputeAction(null, form());
    expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/Sent to finance/) });
    expect(h.db.thread.create).toHaveBeenCalledTimes(1);
  });

  it("does not re-render the earnings page, which would wipe that answer", async () => {
    await raiseDisputeAction(null, form());
    expect(h.revalidatePath).toHaveBeenCalledWith("/tutor/messages");
    expect(h.revalidatePath).not.toHaveBeenCalledWith("/tutor/earnings");
    expect(h.revalidatePath).not.toHaveBeenCalledWith("/tutor/earnings/");
  });

  it("links to the thread at its canonical URL, so the link is not a redirect", async () => {
    const created = await raiseDisputeAction(null, form());
    expect(created).toMatchObject({ href: "/tutor/messages/?thread=thread_new" });

    h.db.thread.findFirst.mockResolvedValue({ id: "thread_open" });
    const existing = await raiseDisputeAction(null, form());
    expect(existing).toMatchObject({ ok: true, href: "/tutor/messages/?thread=thread_open" });
  });
});

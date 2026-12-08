import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Demo requests reach the demand desk through the same intake as every other
 * public form (`ingestLead`), from two directions:
 *
 *   1. **The modal, within the click.** The backend writes the DemoRequest; the
 *      modal hands its id to `recordDemoRequestLead`, which must only ever
 *      ingest a request belonging to the signed-in student — a server action is
 *      a public endpoint, so the id is a claim, not a fact.
 *   2. **The sweep, for everything the click missed.** Bounded, recent only,
 *      and it never re-ingests a request that already has a lead.
 */

const db = vi.hoisted(() => ({
  demoRequest: { findMany: vi.fn(), findFirst: vi.fn() },
  lead: { findMany: vi.fn() },
}));
const h = vi.hoisted(() => ({ ingestLead: vi.fn(), getServerUser: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../ingest", () => ({ ingestLead: h.ingestLead }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));

const { sweepDemoRequestLeads } = await import("../demo-intake");
const { recordDemoRequestLead } = await import("../demo-actions");

const NOW = new Date("2026-12-08T10:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  h.ingestLead.mockResolvedValue({ leadId: "lead-1", ownerId: "staff-a", created: true });
  h.getServerUser.mockResolvedValue({ id: "student-1" });
  db.demoRequest.findFirst.mockResolvedValue({ id: "req-1", subject: "IB Physics HL" });
  db.demoRequest.findMany.mockResolvedValue([]);
  db.lead.findMany.mockResolvedValue([]);
});

describe("recordDemoRequestLead", () => {
  it("routes the student's own request through the shared intake", async () => {
    await expect(recordDemoRequestLead({ requestId: "req-1", sourcePage: "/tutors/" })).resolves.toEqual({ ok: true });

    expect(db.demoRequest.findFirst).toHaveBeenCalledWith({
      where: { id: "req-1", studentId: "student-1" },
      select: { id: true, subject: true },
    });
    expect(h.ingestLead).toHaveBeenCalledWith({
      sourceType: "DemoRequest",
      sourceId: "req-1",
      source: "/tutors/",
      subject: "IB Physics HL",
    });
  });

  it("ingests nothing for a request that is not the caller's", async () => {
    db.demoRequest.findFirst.mockResolvedValue(null);

    await expect(recordDemoRequestLead({ requestId: "someone-elses" })).resolves.toEqual({ ok: false });
    expect(h.ingestLead).not.toHaveBeenCalled();
  });

  it("ingests nothing without a session", async () => {
    h.getServerUser.mockResolvedValue(null);

    await expect(recordDemoRequestLead({ requestId: "req-1" })).resolves.toEqual({ ok: false });
    expect(db.demoRequest.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a malformed id before touching the database", async () => {
    await expect(recordDemoRequestLead({ requestId: "x".repeat(65) })).resolves.toEqual({ ok: false });
    await expect(recordDemoRequestLead({ requestId: "   " })).resolves.toEqual({ ok: false });
    expect(db.demoRequest.findFirst).not.toHaveBeenCalled();
  });

  it("never throws back into the modal", async () => {
    db.demoRequest.findFirst.mockRejectedValue(new Error("connection terminated"));
    await expect(recordDemoRequestLead({ requestId: "req-1" })).resolves.toEqual({ ok: false });
  });
});

describe("sweepDemoRequestLeads", () => {
  it("ingests recent requests that have no lead, and only those", async () => {
    db.demoRequest.findMany.mockResolvedValue([
      { id: "req-new", subject: "Maths AA HL" },
      { id: "req-owned", subject: "Chemistry" },
    ]);
    db.lead.findMany.mockResolvedValue([{ sourceId: "req-owned" }]);

    const result = await sweepDemoRequestLeads(NOW);

    expect(result).toEqual({ scanned: 2, ingested: 1, failed: 0 });
    expect(h.ingestLead).toHaveBeenCalledTimes(1);
    expect(h.ingestLead).toHaveBeenCalledWith({
      sourceType: "DemoRequest",
      sourceId: "req-new",
      subject: "Maths AA HL",
      now: NOW,
    });
    expect(db.lead.findMany).toHaveBeenCalledWith({
      where: { sourceType: "DemoRequest", sourceId: { in: ["req-new", "req-owned"] } },
      select: { sourceId: true },
    });
  });

  it("looks back one day only, newest first, and bounds the read", async () => {
    await sweepDemoRequestLeads(NOW);

    const query = db.demoRequest.findMany.mock.calls[0]![0];
    expect(query.where.createdAt).toEqual({ gte: new Date("2026-12-07T10:00:00.000Z"), lte: NOW });
    // Unanswered asks only: a "scheduled" request (an admin booked it, or the
    // family took a confirmed slot) is not a new lead with a clock to breach.
    expect(query.where.status).toBe("new");
    expect(query.orderBy).toEqual({ createdAt: "desc" });
    expect(query.take).toBe(500);
    // Nothing found, so the Lead table is not read at all.
    expect(db.lead.findMany).not.toHaveBeenCalled();
  });

  it("caps how many it ingests in one pass", async () => {
    db.demoRequest.findMany.mockResolvedValue(
      Array.from({ length: 150 }, (_, index) => ({ id: `req-${index}`, subject: null })),
    );

    const result = await sweepDemoRequestLeads(NOW);

    expect(h.ingestLead).toHaveBeenCalledTimes(100);
    expect(result).toMatchObject({ scanned: 150, ingested: 100 });
  });

  it("counts an unroutable request and carries on with the rest", async () => {
    db.demoRequest.findMany.mockResolvedValue([
      { id: "req-a", subject: null },
      { id: "req-b", subject: null },
    ]);
    h.ingestLead
      .mockResolvedValueOnce({ leadId: null, reason: "ingest failed: deadlock" })
      .mockResolvedValueOnce({ leadId: "lead-b" });

    await expect(sweepDemoRequestLeads(NOW)).resolves.toEqual({ scanned: 2, ingested: 1, failed: 1 });
  });
});

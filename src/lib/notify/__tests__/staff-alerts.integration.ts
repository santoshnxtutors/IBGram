/**
 * The staff-alerts sweep against a real Postgres: Prisma accepts every query
 * shape it builds (the `staffMember: { is: null }` filter, the distinct read),
 * an L0 owner is told, and a second tick tells nobody again.
 *
 * Collected only by `vitest.integration.config.ts` with TEST_DATABASE_URL set.
 * Everything it creates, and every notice the sweep raised while it ran, is
 * removed in afterAll.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { prisma } = await import("@/lib/db");
const { sweepStaffAlerts } = await import("../staff-alerts");

const run = randomUUID().slice(0, 8);
const started = new Date();
const KINDS = ["lead.created", "user.signup", "application.received", "demo.booked", "payment.succeeded", "payment.failed"];
const ids = { ownerUser: "", owner: "", student: "", lead: "" };

beforeAll(async () => {
  const ownerUser = await prisma.user.create({
    data: { email: `itest-${run}-owner@example.test`, username: `itest-${run}-owner`, passwordHash: "x", status: "active" },
    select: { id: true },
  });
  const owner = await prisma.staffMember.create({ data: { userId: ownerUser.id, level: "owner", status: "active" }, select: { id: true } });
  const student = await prisma.user.create({
    data: {
      email: `itest-${run}-student@example.test`,
      username: `itest-${run}-student`,
      passwordHash: "x",
      status: "active",
      accountType: "student",
    },
    select: { id: true },
  });
  const lead = await prisma.lead.create({
    data: { sourceType: "contact_form", sourceId: `itest-${run}`, subject: "IB Maths", city: "Gurgaon" },
    select: { id: true },
  });
  Object.assign(ids, { ownerUser: ownerUser.id, owner: owner.id, student: student.id, lead: lead.id });
});

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { kind: { in: KINDS }, createdAt: { gte: started }, staffId: { not: null } } });
  await prisma.lead.deleteMany({ where: { id: ids.lead } });
  await prisma.staffMember.deleteMany({ where: { id: ids.owner } });
  await prisma.user.deleteMany({ where: { id: { in: [ids.ownerUser, ids.student] } } });
  await prisma.$disconnect();
});

describe("sweepStaffAlerts on Postgres", () => {
  it("tells the owner about a new enquiry and a new student, once", async () => {
    const first = await sweepStaffAlerts(new Date());
    expect(first.errors).toEqual([]);

    const mine = () =>
      prisma.notification.findMany({
        where: { staffId: ids.owner, subjectId: { in: [ids.lead, ids.student] } },
        select: { kind: true, title: true, href: true },
        orderBy: { kind: "asc" },
      });
    expect(await mine()).toEqual([
      { kind: "lead.created", title: "New enquiry: IB Maths · Gurgaon", href: `/admin/demand?focus=${ids.lead}` },
      { kind: "user.signup", title: "New student signup", href: `/admin/students/${ids.student}` },
    ]);

    const second = await sweepStaffAlerts(new Date());
    expect(second.raised).toBe(0);
    expect(await mine()).toHaveLength(2);
  });
});

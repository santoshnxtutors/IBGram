/**
 * The student record's audit trail against a real Postgres.
 *
 * Collected only by `vitest.integration.config.ts`, and only with
 * TEST_DATABASE_URL set (`scripts/test-db/guard.ts` refuses anything that
 * could be production). `student-360.test.ts` answers the WHERE in a mock;
 * this shows Prisma accepts it and Postgres reads it the same way, the JSON
 * path on `metadata.familyId` included: a family change shows on each student
 * the family covers, and another household's does not. The second test runs
 * the console's own writers and asks Postgres how it reads the trail. The
 * third sends each writer twice at once, as a double click does, and finds one
 * change and one row on the trail.
 *
 * Everything is tagged with one run id and removed in afterAll.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it, vi } from "vitest";

const { run, STAFF } = vi.hoisted(() => {
  const run = globalThis.crypto.randomUUID().slice(0, 8);
  // `env:` ids are the cutover owner's, stored as a null actor: no User row needed.
  return { run, STAFF: { staffId: "env:itest", userId: "env:itest", username: `itest-${run}-staff`, level: "L0", ip: null, userAgent: null, requestId: null } };
});

// The real `can`, `canSeeContactDetails` and the gates read the staff session's cookies.
vi.mock("../access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../access")>()),
  can: vi.fn(async () => true),
  canSeeContactDetails: vi.fn(async () => false),
  getStaffContext: vi.fn(async () => STAFF),
  requireCapability: vi.fn(async () => STAFF),
  requireConfirmed: vi.fn(async () => STAFF),
}));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (load: unknown) => load }));

// The app's client, keeping its SQL so a test can ask Postgres for the plan.
// `@/lib/db` reuses the client it finds here, so it is set before the import.
const statements: Array<{ query: string; params: string }> = [];
const logged = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
logged.$on("query", (event) => statements.push({ query: event.query, params: event.params }));
globalThis.__ibgramPrisma = logged as unknown as PrismaClient;

const { prisma } = await import("@/lib/db");
const { loadStudent360 } = await import("../student-360");
const families = await import("../families");
const { revokeParentInviteAction } = await import("../../families/actions");

const tag = (name: string) => `itest-${run}-${name}`;
const ours = { id: { startsWith: `itest-${run}-` } };
/** Made by the real writers, so not tagged: removed by these ids. */
const made: string[] = [];

afterAll(async () => {
  // Each table on its own, so one failure cannot leave the rest behind.
  const steps = [
    () => prisma.auditLog.deleteMany({ where: { OR: [ours, { metadata: { path: ["actorUsername"], equals: STAFF.username } }] } }),
    () => prisma.familyMember.deleteMany({ where: ours }),
    // Their members, consents and invites go with them.
    () => prisma.family.deleteMany({ where: { OR: [ours, { id: { in: made } }] } }),
    () => prisma.user.deleteMany({ where: { OR: [ours, { email: { startsWith: `itest-${run}-` } }] } }),
  ];
  for (const step of steps) await step().catch(() => undefined);
  await prisma.$disconnect();
});

it("shows a family change on each student the family covers, and nothing from another household", async () => {
  const users = { parent: tag("u-parent"), aarav: tag("u-aarav"), diya: tag("u-diya"), other: tag("u-other") };
  await prisma.user.createMany({
    data: Object.values(users).map((id) => ({ id, email: `${id}@example.test`, username: id, passwordHash: "x" })),
  });
  const home = tag("f-home");
  const away = tag("f-away");
  await prisma.family.createMany({ data: [{ id: home, name: "Integration household" }, { id: away, name: "Other household" }] });
  const members = { parent: tag("m-parent"), aarav: tag("m-aarav"), diya: tag("m-diya"), other: tag("m-other") };
  await prisma.familyMember.createMany({
    data: [
      { id: members.parent, familyId: home, userId: users.parent, role: "parent" },
      { id: members.aarav, familyId: home, userId: users.aarav, role: "student" },
      { id: members.diya, familyId: home, userId: users.diya, role: "student" },
      { id: members.other, familyId: away, userId: users.other, role: "student" },
    ],
  });
  // Shaped as families.ts and the student's account page write them.
  await prisma.auditLog.createMany({
    data: [
      {
        id: tag("a-console"),
        action: "family.parent_permissions_changed",
        entityType: "User",
        entityId: users.parent,
        metadata: { familyId: home, memberId: members.parent, reason: "Both students asked us on the phone." },
        beforeJson: { permissions: {} },
        afterJson: { permissions: { chat: true } },
      },
      {
        id: tag("a-student"),
        action: "family.parent_permissions_changed",
        entityType: "FamilyMember",
        entityId: members.parent,
        metadata: { familyId: home },
        beforeJson: { permissions: { chat: true } },
        afterJson: { permissions: {} },
      },
      // Written before these rows carried the family.
      { id: tag("a-old"), action: "family.parent_removed", entityType: "FamilyMember", entityId: members.parent },
      { id: tag("a-primary"), action: "family.primary.set", entityType: "Family", entityId: home, metadata: { familyId: home } },
      { id: tag("a-away"), action: "family.member.add", entityType: "User", entityId: users.other, metadata: { familyId: away } },
      { id: tag("a-away-end"), action: "family.member.end", entityType: "FamilyMember", entityId: members.other },
      { id: tag("a-parent-own"), action: "student.password_reset_sent", entityType: "User", entityId: users.parent, metadata: { via: "backend" } },
    ],
  });

  const expected = [tag("a-console"), tag("a-old"), tag("a-primary"), tag("a-student")].sort();
  for (const student of [users.aarav, users.diya]) {
    const record = await loadStudent360(student, new Date());
    if (!record?.audit.ok) throw new Error(`no audit trail for ${student}`);
    expect(record.audit.data.rows.map((row) => row.id).sort(), student).toEqual(expected);
    expect(record.audit.data.total, student).toBe(expected.length);
  }
});

it("shows the real writes on each member's record up to the day they left, read through the AuditLog indexes", async () => {
  const REASON = "Asked for by the family on the phone today.";
  const ids = { parent: tag("w-parent"), aarav: tag("w-aarav"), diya: tag("w-diya"), other: tag("w-other") };
  const email = (id: string) => `${id}@example.test`;
  await prisma.user.createMany({ data: Object.values(ids).map((id) => ({ id, email: email(id), username: id, passwordHash: "x" })) });
  // A departure is dated by Node's clock and an audit row by Prisma's, which on
  // Windows can be a timer tick (16 ms) apart: writes either side of a departure
  // are spaced further apart than that.
  const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

  const home = await families.createFamily({ name: `Trail household ${run}` });
  const away = await families.createFamily({ name: `Other household ${run}` });
  made.push(home.id, away.id);
  const parent = await families.addMember({ familyId: home.id, email: email(ids.parent), role: "parent" });
  await families.addMember({ familyId: home.id, email: email(ids.aarav), role: "student" });
  // Aarav turns the parent's chat on from his account page, written as student/account/actions.ts writes it.
  await prisma.$transaction([
    prisma.familyMember.update({ where: { id: parent.memberId }, data: { permissions: { chat: true } } }),
    prisma.auditLog.create({
      data: {
        id: tag("w-chat"),
        actorId: ids.aarav,
        action: "family.parent_permissions_changed",
        entityType: "FamilyMember",
        entityId: parent.memberId,
        beforeJson: { permissions: {} },
        afterJson: { permissions: { chat: true } },
        metadata: { familyId: home.id },
      },
    }),
  ]);
  expect((await families.addMember({ familyId: home.id, email: email(ids.diya), role: "student" })).permissionsOffFor).toHaveLength(1);
  await families.setParentPermissions({ familyId: home.id, memberId: parent.memberId, permissions: { chat: true }, reason: REASON });
  await families.setPrimaryContact({ familyId: home.id, memberId: parent.memberId });
  const raj = await families.inviteParent({ familyId: home.id, name: "Raj Menon", email: email(tag("w-raj")), role: "guardian" });
  const consent = await families.recordConsent({
    kind: "recording",
    statement: "We agree that IB Gram may record our children's online classes.",
    familyId: home.id,
  });
  await families.revokeConsent({ consentId: consent.id, reason: REASON });
  await prisma.parentInvite.create({
    data: {
      id: tag("w-invite"),
      token: tag("w-token"),
      familyId: home.id,
      studentId: ids.aarav,
      invitedByUserId: ids.aarav,
      channel: "email",
      to: "grandparent@example.test",
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const withdraw = new FormData();
  withdraw.set("inviteId", tag("w-invite"));
  withdraw.set("reason", REASON);
  expect(await revokeParentInviteAction(withdraw)).toEqual({ ok: true, message: "Invite withdrawn. The link no longer works." });
  // A second press withdraws nothing, so it leaves no row (counted below).
  expect(await revokeParentInviteAction(withdraw)).toEqual({ ok: false, error: "That invite was already accepted or withdrawn." });
  await pause();
  await families.endMembership({ familyId: home.id, memberId: raj.memberId, reason: REASON });
  await pause();
  await families.setParentPermissions({ familyId: home.id, memberId: parent.memberId, permissions: {}, reason: REASON });
  await pause();
  // Aarav removes the parent from his account page.
  const parentLeft = new Date();
  await prisma.$transaction([
    prisma.familyMember.update({ where: { id: parent.memberId }, data: { leftAt: parentLeft, isPrimary: false } }),
    prisma.auditLog.create({
      data: {
        id: tag("w-removed"),
        actorId: ids.aarav,
        action: "family.parent_removed",
        entityType: "FamilyMember",
        entityId: parent.memberId,
        beforeJson: { leftAt: null, isPrimary: true },
        afterJson: { leftAt: parentLeft.toISOString(), isPrimary: false },
        metadata: { familyId: home.id },
      },
    }),
  ]);
  await pause();
  await families.recordConsent({ kind: "marketing", statement: "We agree to receive course updates by email.", familyId: home.id });
  await families.addMember({ familyId: away.id, email: email(ids.other), role: "student" });

  const rajId = (await prisma.user.findFirstOrThrow({ where: { email: email(tag("w-raj")) }, select: { id: true } })).id;
  async function actionsOn(userId: string) {
    const record = await loadStudent360(userId, new Date());
    if (!record?.audit.ok) throw new Error(`no audit trail for ${userId}`);
    expect(record.audit.data.total, userId).toBe(record.audit.data.rows.length);
    return record.audit.data.rows.map((row) => row.action).sort();
  }
  const upToRaj = [
    "family.create",
    "family.member.add",
    "family.member.add",
    "family.member.add",
    "family.parent_permissions_changed",
    "family.parent_permissions_changed",
    "family.primary.set",
    "family.parent.invite",
    "consent.record",
    "consent.revoke",
    "family.invite_revoked",
    "family.member.end",
  ];
  const upToParent = [...upToRaj, "family.parent_permissions_changed", "family.parent_removed"];
  const all = [...upToParent, "consent.record"];
  expect(await actionsOn(ids.aarav)).toEqual(all.sort());
  expect(await actionsOn(ids.diya)).toEqual(all.sort());
  expect(await actionsOn(ids.parent)).toEqual(upToParent.sort());
  expect(await actionsOn(rajId)).toEqual(upToRaj.sort());
  expect(await actionsOn(ids.other)).toEqual(["family.create", "family.member.add"]);

  // How Postgres reads the trail. With only bitmap scans left to it, a branch
  // no index serves forces a scan of the whole of AuditLog.
  statements.length = 0;
  await loadStudent360(ids.aarav, new Date());
  const reads = statements.filter((entry) => /FROM "\w+"\."AuditLog"/.test(entry.query));
  expect(reads).toHaveLength(2);
  const literal = (value: unknown) =>
    typeof value === "number" ? String(value) : value === null ? "NULL" : `'${String(value).replace(/'/g, "''")}'`;
  const plans = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
    await tx.$executeRawUnsafe("SET LOCAL enable_indexscan = off");
    await tx.$executeRawUnsafe("SET LOCAL enable_indexonlyscan = off");
    const out: string[] = [];
    for (const read of reads) {
      const params = JSON.parse(read.params) as unknown[];
      // The log holds a JSON filter's value unencoded, so it is encoded here.
      const sql = read.query.replace(/(jsonb = )?\$(\d+)/g, (_, json: string | undefined, index: string) => {
        const value = params[Number(index) - 1];
        return json ? `${json}${literal(JSON.stringify(value))}` : literal(value);
      });
      const plan = await tx.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(`EXPLAIN ${sql}`);
      out.push(plan.map((line) => line["QUERY PLAN"]).join("\n"));
    }
    return out;
  });
  for (const plan of plans) {
    expect(plan).not.toMatch(/Seq Scan on "AuditLog"/);
    expect(plan).toMatch(/Bitmap Index Scan on "AuditLog_entityId_idx"/);
  }
});

it("lets one of two submits sent at once through, and files one row for it", async () => {
  const REASON = "Asked for by the family on the phone today.";
  const parentId = tag("r-parent");
  const email = (id: string) => `${id}@example.test`;
  await prisma.user.create({ data: { id: parentId, email: email(parentId), username: parentId, passwordHash: "x" } });
  const home = await families.createFamily({ name: `Race household ${run}` });
  made.push(home.id);
  const filed = (action: string) =>
    prisma.auditLog.count({ where: { action, metadata: { path: ["familyId"], equals: home.id } } });

  /** One goes through; the other is refused with a sentence, or by User.email being unique. */
  async function twice<T>(submit: () => Promise<T>) {
    const [first, second] = await Promise.allSettled([submit(), submit()]);
    const done = [first, second].filter((result): result is PromiseFulfilledResult<Awaited<T>> => result.status === "fulfilled");
    const refused = [first, second].filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(done).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const reason = refused[0]!.reason as { code?: unknown };
    expect(reason instanceof families.FamilyError || reason.code === "P2002", String(reason)).toBe(true);
    return done[0]!.value;
  }

  const parent = await twice(() => families.addMember({ familyId: home.id, email: email(parentId), role: "parent" }));
  expect(await prisma.familyMember.count({ where: { familyId: home.id, userId: parentId } })).toBe(1);
  // From a grant never set (NULL), then from one that is.
  await twice(() => families.setParentPermissions({ familyId: home.id, memberId: parent.memberId, permissions: { chat: true }, reason: REASON }));
  await twice(() => families.setParentPermissions({ familyId: home.id, memberId: parent.memberId, permissions: {}, reason: REASON }));
  await twice(() => families.setPrimaryContact({ familyId: home.id, memberId: parent.memberId }));
  const consent = await families.recordConsent({
    kind: "recording",
    statement: "We agree that IB Gram may record our children's online classes.",
    familyId: home.id,
  });
  const withdrawn = await twice(() => families.revokeConsent({ consentId: consent.id, reason: REASON }));
  const raj = await twice(() => families.inviteParent({ familyId: home.id, name: "Raj Menon", email: email(tag("r-raj")) }));
  await twice(() => families.endMembership({ familyId: home.id, memberId: raj.memberId, reason: REASON }));

  expect(await filed("family.member.add")).toBe(1);
  expect(await filed("family.parent_permissions_changed")).toBe(2);
  expect(await filed("family.primary.set")).toBe(1);
  expect(await filed("consent.revoke")).toBe(1);
  expect(await filed("family.parent.invite")).toBe(1);
  expect(await filed("family.member.end")).toBe(1);
  expect(await prisma.user.count({ where: { email: email(tag("r-raj")) } })).toBe(1);
  // The withdrawal kept is the one that went through.
  expect((await prisma.consentRecord.findUniqueOrThrow({ where: { id: consent.id } })).revokedAt).toEqual(withdrawn.revokedAt);
  // consent.record is filed on its consent.
  expect(await prisma.auditLog.count({ where: { action: "consent.record", entityType: "ConsentRecord", entityId: consent.id } })).toBe(1);
});

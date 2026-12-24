import "server-only";

import { randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { sharedLimit } from "@/lib/rate-limit-shared";
import { absoluteUrl } from "@/lib/seo/slug-utils";

import { addTally, levelFor } from "./marking";
import { devicesOf, DEVICE_FLAG, inviteLimit, joinLimit } from "./abuse";
import { INVITE_DAYS, inviteWhatsApp, longDate, renewedUntil, type InviteInput } from "./licence-mail";
import { PLANS, SWAPS_PER_SEAT, type PlanKey } from "./license-plans";
import { endOfDay } from "./offer";
import { invitable } from "./org-rules";
import { scopeFor, type Tally } from "./types";

/**
 * Multi-login licences: seats, invitations and the teacher view. A seat is
 * an ordinary ResAccess row (source "seat") for the learner, so every paid
 * page and action gates a seated learner exactly like a buyer. Removing a
 * learner revokes that row at once.
 */

type Tx = Prisma.TransactionClient;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const norm = (email: string) => email.trim().toLowerCase();

async function grant(tx: Tx, seat: { id: string }, userId: string, license: { id: string; validUntil: Date; product: { slug: string; kind: string } }) {
  const access = await tx.resAccess.create({
    data: { userId, scope: scopeFor(license.product), validUntil: license.validUntil, source: "seat", note: `licence ${license.id}` },
    select: { id: true },
  });
  await tx.resSeat.update({ where: { id: seat.id }, data: { userId, status: "active", accessId: access.id, joinedAt: new Date() } });
}

/** Called inside order fulfilment: a paid multi-seat order becomes a licence, and its buyer gets the teacher's own access. */
export async function licenseFromOrder(
  tx: Tx,
  order: { id: string; userId: string; seats: number; plan: string; productId: string; validUntil: Date; title: string },
) {
  const validUntil = order.validUntil;
  return tx.resLicense.create({
    data: {
      productId: order.productId,
      ownerId: order.userId,
      plan: order.plan,
      seats: order.seats,
      name: order.title,
      validUntil,
      orderId: order.id,
    },
    select: { id: true, validUntil: true },
  });
}

export type LicenseSummary = {
  id: string;
  name: string;
  plan: PlanKey;
  seats: number;
  /** Seats the owner may hand out: in a study group the buyer holds one. */
  capacity: number;
  used: number;
  status: "active" | "suspended";
  validUntil: string;
  product: { slug: string; title: string };
};

export async function licensesOwnedBy(ownerId: string): Promise<LicenseSummary[]> {
  const rows = await prisma.resLicense.findMany({
    where: { ownerId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      plan: true,
      seats: true,
      status: true,
      validUntil: true,
      product: { select: { slug: true, title: true } },
      _count: { select: { members: { where: { status: { in: ["invited", "active"] } } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    plan: r.plan as PlanKey,
    seats: r.seats,
    capacity: invitable(r.plan, r.seats),
    used: r._count.members,
    status: r.status as "active" | "suspended",
    validUntil: r.validUntil.toISOString(),
    product: r.product,
  }));
}

async function ownLicense(ownerId: string, licenseId: string) {
  return prisma.resLicense.findFirst({
    where: { id: licenseId, ownerId },
    select: { id: true, plan: true, seats: true, status: true, validUntil: true, product: { select: { id: true, slug: true, kind: true, details: true } } },
  });
}

const resendLimit = sharedLimit("res-invite-resend", 3, 24 * 60 * 60_000);
const newToken = () => ({ token: randomBytes(18).toString("base64url"), tokenUntil: new Date(Date.now() + INVITE_DAYS * 86_400_000) });

/** Everything an invitation needs about the licence, read once for a batch. */
async function inviteContext(licenseId: string) {
  const l = await prisma.resLicense.findUniqueOrThrow({
    where: { id: licenseId },
    select: { name: true, plan: true, owner: { select: { firstName: true, lastName: true } }, product: { select: { title: true } } },
  });
  return {
    teacher: [l.owner.firstName, l.owner.lastName].filter(Boolean).join(" ") || null,
    licence: `${PLANS[l.plan as PlanKey]?.name ?? "Team"} licence`,
    course: l.product.title.split(":")[0],
  };
}

const inviteFor = (ctx: Awaited<ReturnType<typeof inviteContext>>, seat: { email: string; token: string; tokenUntil: Date }): InviteInput => ({
  ...ctx,
  email: seat.email,
  link: absoluteUrl(`/join/${seat.token}/`),
  until: longDate(seat.tokenUntil),
});

/** Email one invitation and stamp the seat. A failed send leaves the link valid for the teacher to copy or resend. */
async function sendInvite(seatId: string, input: InviteInput) {
  // The editable "resources.seat.invite" template (email centre), falling back to licence-mail.ts.
  const sent = await sendTemplatedEmail({
    eventType: "resources.seat.invite",
    templateKey: "resources.seat.invite",
    to: input.email,
    variables: { teacher: input.teacher ?? "", licence: input.licence, course: input.course, email: input.email, until: input.until, ctaHref: input.link },
    mustShow: input.link,
  }).catch(() => null);
  if (sent?.ok) await prisma.resSeat.update({ where: { id: seatId }, data: { invitesSent: { increment: 1 }, lastInviteAt: new Date() } }).catch(() => null);
  return !!sent?.ok;
}

/**
 * Invite learners by email: each gets their private join link by email (and
 * the teacher can copy it or a WhatsApp message). Capped by free seats and by
 * the yearly swap allowance.
 */
export async function inviteLearners(ownerId: string, licenseId: string, emails: string[]) {
  const license = await ownLicense(ownerId, licenseId);
  if (!license) return { ok: false as const, error: "That licence was not found." };
  if (license.status !== "active") return { ok: false as const, error: "This licence is paused while we look into how it is being used. Contact us." };
  if (await inviteLimit(ownerId)) return { ok: false as const, error: "Too many changes in an hour. Try again later." };
  if (license.validUntil < new Date()) return { ok: false as const, error: "This licence has ended. Renew it to add learners." };

  const wanted = [...new Set(emails.map(norm).filter((e) => EMAIL.test(e)))].slice(0, 500);
  if (wanted.length === 0) return { ok: false as const, error: "Add at least one valid email address." };

  const result = await prisma.$transaction(async (tx) => {
    const seats = await tx.resSeat.findMany({ where: { licenseId }, select: { id: true, email: true, status: true, removedAt: true } });
    const live = seats.filter((s) => s.status !== "removed");
    const already = new Set(live.map((s) => s.email));
    const fresh = wanted.filter((e) => !already.has(e));
    const capacity = invitable(license.plan, license.seats);
    const free = capacity - live.length;
    if (fresh.length > free) return { ok: false as const, error: `Only ${free} seat${free === 1 ? "" : "s"} left on this licence.` };
    // Learners in the last 12 months: everyone seated now, plus everyone removed within the year.
    // A seat may change hands SWAPS_PER_SEAT times a year (leavers, mistakes), not round a whole class.
    const yearAgo = new Date(Date.now() - 365 * 86_400_000);
    const recent = seats.filter((s) => s.status !== "removed" || (s.removedAt && s.removedAt > yearAgo)).length;
    if (recent + fresh.length > capacity * (1 + SWAPS_PER_SEAT)) {
      return { ok: false as const, error: "This licence has used its learner changes for the year. Contact us if a class has changed." };
    }

    const created: { id: string; email: string; token: string; tokenUntil: Date }[] = [];
    for (const email of fresh) {
      const link = newToken();
      const seat = await tx.resSeat.upsert({
        where: { licenseId_email: { licenseId, email } },
        create: { licenseId, email, ...link },
        update: { status: "invited", ...link, userId: null, accessId: null, removedAt: null, invitedAt: new Date(), joinedAt: null },
        select: { id: true },
      });
      created.push({ id: seat.id, email, ...link });
    }
    return { ok: true as const, created, skipped: wanted.length - fresh.length };
  });
  if (!result.ok) return result;
  // Emails after the seats are saved, never inside the transaction.
  const ctx = await inviteContext(licenseId);
  let emailed = 0;
  for (const seat of result.created) if (await sendInvite(seat.id, inviteFor(ctx, seat))) emailed += 1;
  return { ok: true as const, invited: result.created.length, emailed, skipped: result.skipped };
}

/** Send a waiting learner a fresh link (the old one stops working). Three a day per learner. */
export async function resendInvite(ownerId: string, seatId: string) {
  const seat = await prisma.resSeat.findFirst({
    where: { id: seatId, status: "invited", license: { ownerId } },
    select: { id: true, email: true, licenseId: true, license: { select: { status: true, validUntil: true } } },
  });
  if (!seat) return { ok: false as const, error: "That learner has already joined or is no longer on the licence." };
  if (seat.license.status !== "active") return { ok: false as const, error: "This licence is paused. Contact us." };
  if (seat.license.validUntil < new Date()) return { ok: false as const, error: "This licence has ended. Renew it first." };
  if (await resendLimit(seat.id)) return { ok: false as const, error: "That learner has had three emails today. Copy the link or WhatsApp message instead." };
  const link = newToken();
  await prisma.resSeat.update({ where: { id: seat.id }, data: link });
  const sent = await sendInvite(seat.id, inviteFor(await inviteContext(seat.licenseId), { email: seat.email, ...link }));
  return sent ? { ok: true as const } : { ok: false as const, error: "We made a new link but could not email it. Copy it and send it yourself." };
}

/** The WhatsApp message for a waiting learner, built on the server so the teacher's copy matches the email. */
export async function whatsAppInvite(ownerId: string, seatId: string) {
  const seat = await prisma.resSeat.findFirst({
    where: { id: seatId, status: "invited", license: { ownerId } },
    select: { email: true, token: true, tokenUntil: true, licenseId: true },
  });
  if (!seat?.token || !seat.tokenUntil || seat.tokenUntil < new Date()) return null;
  return inviteWhatsApp(inviteFor(await inviteContext(seat.licenseId), { email: seat.email, token: seat.token, tokenUntil: seat.tokenUntil }));
}

/** Remove a learner: the seat frees up and their access ends now. */
export async function removeLearner(ownerId: string, seatId: string) {
  const seat = await prisma.resSeat.findFirst({
    where: { id: seatId, license: { ownerId }, status: { not: "removed" } },
    select: { id: true, accessId: true },
  });
  if (!seat) return { ok: false as const, error: "That learner was not found on your licence." };
  await prisma.$transaction(async (tx) => {
    if (seat.accessId) await tx.resAccess.updateMany({ where: { id: seat.accessId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.resSeat.update({ where: { id: seat.id }, data: { status: "removed", removedAt: new Date(), token: null } });
  });
  return { ok: true as const };
}

const TOKEN = /^[A-Za-z0-9_-]{20,40}$/;

/** "a•••@school.org": enough for the learner to know which account to use, not enough to harvest. */
/**
 * The watermark's school line: the licence that seats this learner on this
 * product (the latest, if more than one), or that this teacher owns. Null for
 * a student's own purchase. One small indexed read per paid page.
 */
export async function watermarkOrg(userId: string, slug: string): Promise<string | null> {
  const seat = await prisma.resSeat.findFirst({
    where: { userId, status: "active", license: { product: { slug } } },
    orderBy: { joinedAt: "desc" },
    select: { license: { select: { name: true } } },
  });
  if (seat) return seat.license.name.trim() || null;
  const owned = await prisma.resLicense.findFirst({ where: { ownerId: userId, product: { slug } }, orderBy: { createdAt: "desc" }, select: { name: true } });
  return owned?.name.trim() || null;
}

export function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  return `${name.slice(0, 1)}${"•".repeat(Math.min(6, Math.max(2, name.length - 1)))}@${domain}`;
}

/** What a join link shows before it is used. */
export async function seatInvite(token: string) {
  if (!TOKEN.test(token)) return null;
  const seat = await prisma.resSeat.findUnique({
    where: { token },
    select: {
      email: true,
      status: true,
      userId: true,
      tokenUntil: true,
      license: { select: { name: true, validUntil: true, owner: { select: { firstName: true, lastName: true } }, product: { select: { slug: true, title: true } } } },
    },
  });
  if (!seat || seat.status === "removed") return null;
  return {
    email: seat.email,
    masked: maskEmail(seat.email),
    status: seat.status as "invited" | "active",
    expired: seat.status === "invited" && !!seat.tokenUntil && seat.tokenUntil < new Date(),
    userId: seat.userId,
    name: seat.license.name,
    teacher: [seat.license.owner.firstName, seat.license.owner.lastName].filter(Boolean).join(" ") || null,
    validUntil: seat.license.validUntil,
    product: seat.license.product,
  };
}

/** Take a seat with its join link. Only the account whose email was invited can. */
export async function joinSeat(user: { id: string; email: string }, token: string) {
  if (!TOKEN.test(token)) return { ok: false as const, error: "That join link is not valid." };
  if (await joinLimit(user.id)) return { ok: false as const, error: "Too many tries. Wait an hour and try again." };
  return prisma.$transaction(async (tx) => {
    const seat = await tx.resSeat.findUnique({
      where: { token },
      select: { id: true, email: true, status: true, userId: true, tokenUntil: true, license: { select: { id: true, status: true, validUntil: true, product: { select: { slug: true, kind: true } } } } },
    });
    if (!seat || seat.status === "removed") return { ok: false as const, error: "This join link has been withdrawn. Ask your teacher for a new one." };
    const href = `/student/resources/${seat.license.product.slug}/`;
    if (seat.status === "active") {
      return seat.userId === user.id ? { ok: true as const, href } : { ok: false as const, error: "This login has already been taken." };
    }
    if (seat.tokenUntil && seat.tokenUntil < new Date()) return { ok: false as const, error: "This join link has expired. Ask your teacher to send a new one." };
    if (norm(user.email) !== seat.email) {
      return { ok: false as const, error: `This invitation is for ${maskEmail(seat.email)}. Sign in with that email to join.` };
    }
    if (seat.license.validUntil < new Date()) return { ok: false as const, error: "This licence has ended. Ask your teacher to renew it." };
    if (seat.license.status !== "active") return { ok: false as const, error: "This licence is paused. Ask your teacher to contact IB Gram." };
    // Claimed once: a second tab or a double click finds the seat taken and stops.
    const claimed = await tx.resSeat.updateMany({ where: { id: seat.id, status: "invited" }, data: { status: "joining" } });
    if (claimed.count === 0) return { ok: false as const, error: "This login has already been taken." };
    await grant(tx, seat, user.id, seat.license);
    return { ok: true as const, href };
  });
}

export type LearnerRow = {
  seatId: string;
  email: string;
  name: string | null;
  status: "invited" | "active";
  /** The join link's secret, while the learner has not joined. Shown to the teacher only. */
  token: string | null;
  /** When the join link stops working, and how many invitation emails went. */
  linkUntil: string | null;
  invitesSent: number;
  linkExpired: boolean;
  joinedAt: string | null;
  lastActive: string | null;
  sittings: number;
  questions: number;
  /** Devices this account signed in from in 30 days; `shared` when it looks like more than one person. */
  devices: number;
  shared: boolean;
  criteria: { key: string; level: number | null; share: number | null }[];
};

/** The teacher view: every learner on the licence with their activity and criterion levels. Owner only. */
export async function licenseLearners(ownerId: string, licenseId: string) {
  const license = await prisma.resLicense.findFirst({
    where: { id: licenseId, ownerId },
    select: {
      id: true,
      name: true,
      plan: true,
      seats: true,
      status: true,
      validUntil: true,
      product: { select: { id: true, slug: true, title: true, details: true } },
      members: {
        where: { status: { in: ["invited", "active"] } },
        orderBy: { invitedAt: "asc" },
        select: { id: true, email: true, status: true, token: true, tokenUntil: true, invitesSent: true, joinedAt: true, userId: true, user: { select: { firstName: true, lastName: true } } },
      },
    },
  });
  if (!license) return null;
  // A year product's questions and attempts live on its pool; a bundle's (the Family Pass) on each course it
  // includes and their pools, so a parent sees what each child did in every course.
  const pd = (license.product.details ?? {}) as { pool?: string; includes?: string[] };
  const opened = [...(pd.includes ?? []), ...(pd.pool ? [pd.pool] : [])];
  const courses = opened.length ? await prisma.resProduct.findMany({ where: { slug: { in: opened } }, select: { id: true, details: true } }) : [];
  const pools = courses.map((c) => (c.details as { pool?: string } | null)?.pool).filter((s): s is string => !!s && !opened.includes(s));
  const poolRows = pools.length ? await prisma.resProduct.findMany({ where: { slug: { in: pools } }, select: { id: true } }) : [];
  const productIds = [...new Set([...(pd.pool ? [] : [license.product.id]), ...courses.map((c) => c.id), ...poolRows.map((r) => r.id)])];
  const ids = license.members.map((m) => m.userId).filter((id): id is string => !!id);
  const [attempts, marks, devices] = await Promise.all([
    prisma.resAttempt.findMany({
      where: { userId: { in: ids }, productId: { in: productIds } },
      orderBy: { createdAt: "desc" },
      select: { userId: true, byCriterion: true, createdAt: true },
    }),
    prisma.resMark.groupBy({ by: ["userId"], where: { userId: { in: ids }, question: { productId: { in: productIds } } }, _count: true }),
    devicesOf(ids),
  ]);
  const learners: LearnerRow[] = license.members.map((m) => {
    const mine = m.userId ? attempts.filter((a) => a.userId === m.userId) : [];
    const tally: Tally = {};
    for (const a of mine.slice(0, 40)) addTally(tally, a.byCriterion);
    return {
      seatId: m.id,
      email: m.email,
      name: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(" ") || null,
      status: m.status as "invited" | "active",
      token: m.status === "invited" ? m.token : null,
      linkUntil: m.status === "invited" ? (m.tokenUntil?.toISOString() ?? null) : null,
      invitesSent: m.invitesSent,
      linkExpired: m.status === "invited" && !!m.tokenUntil && m.tokenUntil < new Date(),
      joinedAt: m.joinedAt?.toISOString() ?? null,
      lastActive: mine[0]?.createdAt.toISOString() ?? null,
      sittings: mine.length,
      questions: marks.find((x) => x.userId === m.userId)?._count ?? 0,
      devices: m.userId ? (devices.get(m.userId) ?? 0) : 0,
      shared: !!m.userId && (devices.get(m.userId) ?? 0) >= DEVICE_FLAG,
      criteria: ["A", "B", "C", "D"].map((key) => {
        const row = tally[key];
        return { key, level: row ? (levelFor(row.got, row.max)?.level ?? null) : null, share: row && row.max ? row.got / row.max : null };
      }),
    };
  });
  return {
    id: license.id,
    name: license.name,
    plan: license.plan as PlanKey,
    seats: license.seats,
    capacity: invitable(license.plan, license.seats),
    status: license.status as "active" | "suspended",
    validUntil: license.validUntil.toISOString(),
    product: { slug: license.product.slug, title: license.product.title },
    learners,
  };
}

/** Staff pause a licence being abused: every learner's access ends now; seats stay so a restore puts them back. Inside the caller's audited transaction. */
export async function suspendLicense(tx: Tx, licenseId: string, reason: string) {
  const seats = await tx.resSeat.findMany({ where: { licenseId, status: "active", accessId: { not: null } }, select: { accessId: true } });
  await tx.resAccess.updateMany({ where: { id: { in: seats.map((s) => s.accessId!) }, revokedAt: null }, data: { revokedAt: new Date() } });
  await tx.resLicense.update({ where: { id: licenseId }, data: { status: "suspended", suspendedReason: reason.slice(0, 500) } });
  return { revoked: seats.length };
}

/** Undo a pause: each seated learner gets a fresh access row to the licence's end date. */
export async function restoreLicense(tx: Tx, licenseId: string) {
  const license = await tx.resLicense.findUniqueOrThrow({
    where: { id: licenseId },
    select: { id: true, validUntil: true, product: { select: { slug: true, kind: true } } },
  });
  const seats = await tx.resSeat.findMany({ where: { licenseId, status: "active", userId: { not: null } }, select: { id: true, userId: true } });
  for (const seat of seats) await grant(tx, seat, seat.userId!, license);
  await tx.resLicense.update({ where: { id: licenseId }, data: { status: "active", suspendedReason: null } });
  return { restored: seats.length };
}

/**
 * A paid renewal, inside order fulfilment. The new end runs a full period from
 * the current end (or from today if it has passed), so renewing early loses
 * nothing; every seated learner's access moves to the new end, and the seat
 * count changes to what was bought. Reminders start again for the new period.
 */
export async function renewLicense(tx: Tx, input: { licenseId: string; ownerId: string; seats: number; accessDays: number; accessUntil?: string }) {
  const license = await tx.resLicense.findFirst({ where: { id: input.licenseId, ownerId: input.ownerId }, select: { id: true, validUntil: true } });
  if (!license) throw new Error(`renewal for unknown licence ${input.licenseId}`);
  // A product with a fixed end date renews to that date, never past it.
  const fixed = endOfDay(input.accessUntil);
  const validUntil = fixed && fixed > license.validUntil ? fixed : renewedUntil(license.validUntil, input.accessDays);
  const seats = await tx.resSeat.findMany({ where: { licenseId: license.id, status: "active", accessId: { not: null } }, select: { accessId: true } });
  await tx.resAccess.updateMany({ where: { id: { in: seats.map((x) => x.accessId!) }, revokedAt: null }, data: { validUntil } });
  await tx.resLicense.update({ where: { id: license.id }, data: { validUntil, seats: input.seats, warnedAt: null, endedNoticeAt: null } });
  // Links that ran out while the licence was ending get a fresh window.
  await tx.resSeat.updateMany({ where: { licenseId: license.id, status: "invited", tokenUntil: { lt: new Date() } }, data: { tokenUntil: new Date(Date.now() + INVITE_DAYS * 86_400_000) } });
  return { validUntil };
}

/** What the owner's renewal box needs: the seats in use set the floor for the new count. */
export async function renewalOf(ownerId: string, licenseId: string) {
  const l = await prisma.resLicense.findFirst({
    where: { id: licenseId, ownerId },
    select: { id: true, plan: true, seats: true, status: true, validUntil: true, product: { select: { slug: true, accessDays: true } }, _count: { select: { members: { where: { status: { in: ["invited", "active", "joining"] } } } } } },
  });
  if (!l) return null;
  // A study group's buyer holds a seat too.
  const inUse = l._count.members + (l.plan === "group" ? 1 : 0);
  return { id: l.id, plan: l.plan as PlanKey, seats: l.seats, inUse, status: l.status, validUntil: l.validUntil.toISOString(), slug: l.product.slug, accessDays: l.product.accessDays };
}

import "server-only";

import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "@/lib/db";
import { PRIVATE_ROOT } from "@/lib/documents/private-root";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { sharedLimit } from "@/lib/rate-limit-shared";

import { domainMatches, orgInputErrors, PROOF_MAX_BYTES, sniffProof, type Buyer, type OrgInput, type OrgStatus } from "./org-rules";

/**
 * A school's or institute's application for the School plan.
 *
 * Proof is two things, both required before staff see it: a 6-digit code sent
 * to an official address (so the applicant controls the school's mailbox),
 * and a document (letterhead or registration), stored privately and read
 * only through the admin document route. Staff then approve or reject.
 */

const CODE_TTL_MS = 15 * 60_000;
const MAX_TRIES = 5;
const codeLimit = sharedLimit("res-org-code", 4, 60 * 60_000);
const applyLimit = sharedLimit("res-org-apply", 8, 24 * 60 * 60_000);

const hash = (userId: string, code: string) => createHash("sha256").update(`${userId}:${code}`).digest("hex");

export type OrgView = {
  kind: string;
  name: string;
  country: string;
  city: string;
  website: string | null;
  officialEmail: string;
  role: string;
  students: number | null;
  proofName: string | null;
  emailVerified: boolean;
  status: OrgStatus;
  reviewNote: string | null;
};

export async function orgOf(userId: string): Promise<OrgView | null> {
  const row = await prisma.resOrg.findUnique({ where: { userId } });
  if (!row) return null;
  return {
    kind: row.kind,
    name: row.name,
    country: row.country,
    city: row.city,
    website: row.website,
    officialEmail: row.officialEmail,
    role: row.role,
    students: row.students,
    proofName: row.proofName,
    emailVerified: !!row.emailVerifiedAt,
    status: row.status as OrgStatus,
    reviewNote: row.reviewNote,
  };
}

/** What checkout needs to decide a plan. */
export async function buyerOf(user: { id: string; accountType: string | null }): Promise<Buyer> {
  const org = await prisma.resOrg.findUnique({ where: { userId: user.id }, select: { status: true } }).catch(() => null);
  return { accountType: user.accountType, org: org ? { status: org.status as OrgStatus } : null };
}

/** Save (or re-send) the application. A changed official email must be verified again. */
export async function saveOrg(user: { id: string }, input: OrgInput, proof: File | null) {
  const errors = orgInputErrors(input);
  if (errors.length) return { ok: false as const, error: errors[0] };
  // Counted after the form checks, so a typo does not use up the day's attempts.
  if (await applyLimit(user.id)) return { ok: false as const, error: "Too many changes today. Try again tomorrow." };

  const existing = await prisma.resOrg.findUnique({ where: { userId: user.id } });
  if (existing && (existing.status === "approved" || existing.status === "suspended")) {
    return { ok: false as const, error: "Your organisation is already reviewed. Contact us to change its details." };
  }

  let proofKey = existing?.proofKey ?? null;
  let proofName = existing?.proofName ?? null;
  if (proof && proof.size > 0) {
    if (proof.size > PROOF_MAX_BYTES) return { ok: false as const, error: "The document is over 5 MB. Send a smaller scan or PDF." };
    const bytes = new Uint8Array(await proof.arrayBuffer());
    const type = sniffProof(bytes);
    if (!type) return { ok: false as const, error: "The document must be a PDF, PNG or JPG." };
    const dir = path.join(PRIVATE_ROOT, "org-proof");
    await mkdir(dir, { recursive: true });
    const file = `${Date.now()}-${randomUUID()}.${type}`;
    await writeFile(path.join(dir, file), bytes);
    proofKey = `org-proof/${file}`;
    proofName = proof.name.replace(/[^\w .()-]/g, "").slice(0, 120) || `proof.${type}`;
  }
  if (!proofKey) return { ok: false as const, error: "Attach a document that proves the organisation: a letter on its letterhead, or its registration or affiliation certificate." };

  const email = input.officialEmail.trim().toLowerCase();
  const sameEmail = existing?.emailVerifiedAt && existing.officialEmail === email;
  const data = {
    kind: input.kind,
    name: input.name.trim(),
    country: input.country.trim(),
    city: input.city.trim(),
    website: input.website?.trim() || null,
    officialEmail: email,
    role: input.role.trim(),
    students: input.students ?? null,
    proofKey,
    proofName,
    domainMatch: domainMatches(email, input.website),
    emailVerifiedAt: sameEmail ? existing!.emailVerifiedAt : null,
    status: sameEmail ? "pending" : "draft",
    reviewNote: null,
  };
  await prisma.resOrg.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  if (!sameEmail) {
    const sent = await sendOrgCode(user.id);
    if (!sent.ok) return sent;
  }
  return { ok: true as const, verify: !sameEmail };
}

export async function sendOrgCode(userId: string) {
  const org = await prisma.resOrg.findUnique({ where: { userId }, select: { officialEmail: true, name: true, emailVerifiedAt: true } });
  if (!org) return { ok: false as const, error: "Fill in the application first." };
  if (org.emailVerifiedAt) return { ok: true as const };
  if (await codeLimit(userId)) return { ok: false as const, error: "Too many codes sent. Wait an hour and try again." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await prisma.resOrg.update({ where: { userId }, data: { emailCodeHash: hash(userId, code), emailCodeUntil: new Date(Date.now() + CODE_TTL_MS), emailTries: 0 } });
  // The editable "resources.org.code" template; an edited row that drops the code is not used.
  const sent = await sendTemplatedEmail({
    eventType: "resources.org.code",
    templateKey: "resources.org.code",
    to: org.officialEmail,
    variables: { org: org.name, code },
    mustShow: code,
    secrets: [code],
  }).catch(() => null);
  if (!sent?.ok) return { ok: false as const, error: "We could not send the code just now. Check the email address and try again." };
  return { ok: true as const };
}

export async function verifyOrgCode(userId: string, code: string) {
  const org = await prisma.resOrg.findUnique({ where: { userId }, select: { emailCodeHash: true, emailCodeUntil: true, emailTries: true, proofKey: true, status: true } });
  if (!org?.emailCodeHash || !org.emailCodeUntil) return { ok: false as const, error: "Ask for a new code first." };
  if (org.emailTries >= MAX_TRIES) return { ok: false as const, error: "Too many wrong codes. Ask for a new one." };
  if (org.emailCodeUntil < new Date()) return { ok: false as const, error: "That code has expired. Ask for a new one." };
  await prisma.resOrg.update({ where: { userId }, data: { emailTries: { increment: 1 } } });
  const given = Buffer.from(hash(userId, String(code ?? "").replace(/\D/g, "")));
  if (!timingSafeEqual(given, Buffer.from(org.emailCodeHash))) return { ok: false as const, error: "That code is not right." };
  await prisma.resOrg.update({
    where: { userId },
    data: { emailVerifiedAt: new Date(), emailCodeHash: null, emailCodeUntil: null, status: org.status === "draft" ? "pending" : org.status },
  });
  return { ok: true as const };
}

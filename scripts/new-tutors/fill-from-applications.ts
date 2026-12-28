// Fill a tutor's missing email, phone and login from their own job application.
// A tutor and an application belong together only when the application's adminNotes link to the
// profile, or both carry the same email. A name alone is never enough. Filled fields, existing
// logins and existing passwords are not touched, and a paused profile stays paused.
//   npx tsx --env-file=.env scripts/new-tutors/fill-from-applications.ts                       # dry run
//   npx tsx --env-file=.env scripts/new-tutors/fill-from-applications.ts --write --password=…
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const PASSWORD = process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? "";
const SOURCE = "scripts/new-tutors/fill-from-applications.ts";
const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

// ponytail: only the country codes seen so far; an unknown one throws instead of guessing.
const CODES = ["351", "962", "853", "234", "20", "33", "34", "39", "44", "45", "55", "57", "86", "90", "91", "92"];
/** "+91 9464049546", the format the tutor form stores. A bare 10-digit number is Indian only if the applicant said India. */
function phoneOf(raw: string, country: string) {
  const digits = raw.replace(/\D/g, "");
  if (!raw.trim().startsWith("+")) {
    if (digits.length === 10 && country === "India") return `+91 ${digits}`;
    throw new Error(`no country code on ${raw} (${country})`);
  }
  const code = CODES.find((c) => digits.startsWith(c));
  if (!code) throw new Error(`unknown country code on ${raw}`);
  return `+${code} ${digits.slice(code.length)}`;
}

async function uniqueUsername(email: string) {
  const base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "tutor";
  let username = base;
  for (let i = 2; await prisma.user.findUnique({ where: { username }, select: { id: true } }); i += 1) username = `${base}${i}`;
  return username;
}

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const tutors = await prisma.tutor.findMany({
    where: { deletedAt: null, OR: [{ email: null }, { email: "" }, { phone: null }, { phone: "" }, { userId: null }] },
    select: { id: true, slug: true, displayName: true, email: true, phone: true, userId: true, status: true },
    orderBy: { displayName: "asc" },
  });
  const apps = await prisma.jobApplication.findMany({ orderBy: { createdAt: "desc" }, select: { id: true, email: true, phone: true, adminNotes: true, answersJson: true } });

  const plan = [];
  for (const t of tutors) {
    const app = apps.find((a) => a.adminNotes?.includes(`/tutor-profile/${t.slug}/`) || (t.email && a.email.toLowerCase() === t.email.toLowerCase()));
    if (!app) continue;
    const country = String((app.answersJson as { country?: string } | null)?.country ?? "");
    const email = t.email || app.email.toLowerCase();
    if (!t.userId && (await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } }))) {
      throw new Error(`${t.slug}: ${email} already has an account`);
    }
    plan.push({ t, app, email, phone: t.phone || phoneOf(app.phone ?? "", country), login: !t.userId });
  }
  for (const p of plan) console.log(`${p.t.displayName} [${p.t.status}]: ${[!p.t.email && `email ${p.email}`, !p.t.phone && `phone ${p.phone}`, p.login && "NEW LOGIN"].filter(Boolean).join(", ")}`);
  console.log(`${plan.length} tutors to fill, ${plan.filter((p) => p.login).length} new logins; ${tutors.length - plan.length} have no application`);
  if (!WRITE) return prisma.$disconnect();

  const policy = validatePasswordPolicy(PASSWORD);
  if (!policy.valid) throw new Error(`--password= is missing or fails the password policy: ${policy.errors.join(" ")}`);
  mkdirSync("tmp", { recursive: true });
  writeFileSync(`tmp/fill-from-applications-backup-${Date.now()}.json`, JSON.stringify(plan, null, 1)); // git-ignored
  const passwordHash = await hashPassword(PASSWORD);

  for (const { t, app, email, phone, login } of plan) {
    const username = login ? await uniqueUsername(email) : "";
    await prisma.$transaction(async (tx) => {
      let userId = t.userId;
      if (login) {
        const [firstName, ...rest] = t.displayName.replace(/^Dr\.?\s+/i, "").split(/\s+/);
        userId = (await tx.user.create({
          data: { email, username, passwordHash, firstName: firstName!, lastName: rest.join(" ") || null, accountType: "tutor", status: "active" },
          select: { id: true },
        })).id;
        await tx.auditLog.create({
          data: { action: "tutor.login.create", entityType: "User", entityId: userId, metadata: { tutorId: t.id, email, reason: "Login issued from the tutor's job application.", source: SOURCE } },
        });
        await tx.jobApplication.update({ where: { id: app.id }, data: { adminNotes: `${app.adminNotes ?? ""}\nLogin: ${email} (temp password issued ${today})`.trim() } });
      }
      await tx.tutor.update({ where: { id: t.id }, data: { email, phone, userId } });
    }, { timeout: 60_000, maxWait: 20_000 });
    console.log(`ok   ${t.displayName}`);
  }
  await prisma.$disconnect();

  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: the site stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST", headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors"], paths: plan.map((p) => `/tutor-profile/${p.t.slug}/`), expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });

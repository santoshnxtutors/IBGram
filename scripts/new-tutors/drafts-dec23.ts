// 23 December (owner's request): every self-signup draft goes live, verified, rating 4; every live tutor still
// unverified or unrated gets the same; every application left "received" is closed. Paused profiles are not touched.
// Only what each tutor wrote is used. Nobody's password is touched: these accounts chose their own.
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec23.ts          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec23.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient, type Prisma } from "@prisma/client";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const SOURCE = "scripts/new-tutors/drafts-dec23.ts";
const url = (slug: string) => `https://www.ibgram.com/tutor-profile/${slug}/`;

type Fix = { tutor?: Prisma.TutorUpdateInput; levels?: Record<string, string>; firstName?: string; lastName?: string };
// Keyed by slug. Every draft not listed here goes live as it is.
const FIXES: Record<string, Fix> = {
  "misbah-beig": { levels: { "Environmental Systems and Societies|IB": "DP", "Biology|IB": "DP", "English B|IB": "DP" } },
  "rohini-srivastava": {
    tutor: {
      headline: "IB and IGCSE Maths and Physics Tutor | 13 Years",
      bio: "Rohini Srivastava is a tutor in Prayagraj with 13 years of experience, teaching IB Maths AA and AI, Physics and MYP Sciences, and IGCSE Maths, Physics, Computer Science, English and Hindi.",
      about: "Rohini Srivastava is a tutor based in Prayagraj, Uttar Pradesh, with 13 years of experience. Rohini teaches IB Mathematics: Analysis and Approaches and Applications and Interpretation, IB Physics and MYP Sciences, and IGCSE Mathematics, Physics, Computer Science, English and Hindi.",
      hourlyRate: 1500, currency: "INR", // owner set ₹1,500 on 23 Dec
    },
    levels: { "Math AA|IB": "DP", "Math AI|IB": "DP", "Physics|IB": "DP", "MYP Sciences|IB": "MYP", "English|IGCSE": "IGCSE", "Hindi|IGCSE": "IGCSE", "Mathematics|IGCSE": "IGCSE", "Physics|IGCSE": "IGCSE", "Computer Science|IGCSE": "IGCSE" },
  },
  "jeeva-srikanth": { levels: { "MYP Mathematics|IB": "MYP", "PYP Mathematics|IB": "PYP", "Computer Science|IB": "DP", "Mathematics|IGCSE": "IGCSE", "Computer Science|IGCSE": "IGCSE" } },
  "lucas-ludovick": {
    tutor: {
      bio: "Lucas Ludovick is a Physics and Mathematics tutor based in Kigamboni, Dar es Salaam, Tanzania, with 2 years of experience teaching IB Physics at HL and SL and MYP Mathematics.",
      about: "Lucas Ludovick is a Physics and Mathematics tutor based in Kigamboni, Dar es Salaam, Tanzania, with 2 years of experience. Lucas teaches IB Physics at HL and SL and MYP Mathematics, with the aim of helping each student become their best in both subjects.",
    },
    levels: { "MYP Mathematics|IB": "MYP" },
  },
  "kavitha-s": {
    tutor: {
      displayName: "Kavitha S",
      headline: "IB and IGCSE Physics Tutor | 8 Years",
      bio: "Kavitha S is a Physics tutor based in Chennai with 8 years of experience as a college Physics professor, teaching IB Physics at HL and SL and IGCSE Physics (Core and Extended).",
      about: "Kavitha S is a Physics tutor based in Chennai, Tamil Nadu, with eight years of experience as a Physics professor at college level. Kavitha teaches IB Physics at HL and SL and IGCSE Physics at Core and Extended level.",
    },
    firstName: "Kavitha", lastName: "S",
  },
  "stephen-fapohunda": { levels: { "Biology|IB": "DP" } },
};

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const drafts = await prisma.tutor.findMany({ where: { deletedAt: null, status: "draft" }, include: { subjects: true, locations: true } });
  const unverified = await prisma.tutor.findMany({ where: { deletedAt: null, status: "active", OR: [{ verified: false }, { rating: null }, { approved: false }] }, select: { id: true, slug: true, displayName: true, verified: true, rating: true, approved: true } });
  const received = await prisma.jobApplication.findMany({ where: { status: "received" }, select: { id: true, email: true, firstName: true, lastName: true, adminNotes: true, jobTitleSnapshot: true, answersJson: true } });
  if (WRITE) {
    mkdirSync("tmp", { recursive: true });
    writeFileSync(`tmp/drafts-dec23-backup-${Date.now()}.json`, JSON.stringify({ drafts, unverified, received }, null, 1));
  }
  const touched: string[] = [];

  for (const t of drafts) {
    const f = FIXES[t.slug] ?? {};
    for (const key of Object.keys(f.levels ?? {})) if (!t.subjects.some((s) => `${s.subjectName}|${s.curriculum}` === key)) throw new Error(`${t.slug}: no subject ${key}`);
    if (typeof f.tutor?.bio === "string" && f.tutor.bio.length > 200) throw new Error(`${t.slug}: bio ${f.tutor.bio.length}c`);
    const dupes = t.locations.filter((l, i) => t.locations.findIndex((m) => m.cityId === l.cityId) !== i);
    console.log(`DRAFT ${t.displayName}: -> live, verified, rating ${t.rating ?? 4}${f.tutor ? " | text rewritten" : ""}${f.levels ? ` | ${Object.keys(f.levels).length} levels` : ""}${dupes.length ? ` | ${dupes.length} duplicate locations removed` : ""}`);
    if (!WRITE) continue;
    const v = await prisma.$transaction(async (tx) => {
      await tx.tutor.update({ where: { id: t.id }, data: { ...f.tutor, status: "active", approved: true, verified: true, rating: t.rating ?? 4 } });
      if (f.firstName && t.userId) await tx.user.update({ where: { id: t.userId }, data: { firstName: f.firstName, lastName: f.lastName ?? null } });
      for (const s of t.subjects) {
        const level = f.levels?.[`${s.subjectName}|${s.curriculum}`];
        if (level) await tx.tutorSubject.update({ where: { id: s.id }, data: { level } });
      }
      if (dupes.length) await tx.tutorLocation.deleteMany({ where: { id: { in: dupes.map((l) => l.id) } } });
      const first = t.locations.find((l) => !dupes.includes(l));
      if (first) await tx.tutorLocation.update({ where: { id: first.id }, data: { isPrimary: true } });
      await tx.auditLog.create({ data: { action: "tutor.status", entityType: "Tutor", entityId: t.id, metadata: { source: SOURCE, reason: "Owner asked for every new draft to go live, verified, rating 4." }, beforeJson: { status: t.status, approved: t.approved, verified: t.verified, rating: t.rating?.toString() ?? null }, afterJson: { status: "active", approved: true, verified: true, rating: String(t.rating ?? 4) } } });
      return storedProfileVerdict(tx, t.id);
    }, { timeout: 60_000, maxWait: 20_000 });
    console.log(`  live: ${url(t.slug)} | ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
    touched.push(t.slug);
  }

  for (const t of unverified) {
    console.log(`LIVE ${t.displayName}: verified ${t.verified} -> true | rating ${t.rating ?? "none"} -> ${t.rating ?? 4}`);
    if (!WRITE) continue;
    await prisma.tutor.update({ where: { id: t.id }, data: { verified: true, approved: true, rating: t.rating ?? 4 } });
    await prisma.auditLog.create({ data: { action: "tutor.update", entityType: "Tutor", entityId: t.id, metadata: { source: SOURCE, reason: "Owner asked for every new live tutor to be verified with rating 4." }, beforeJson: { verified: t.verified, rating: t.rating?.toString() ?? null }, afterJson: { verified: true, rating: String(t.rating ?? 4) } } });
    touched.push(t.slug);
  }

  // Close every application still "received": each one now points at the tutor's one profile.
  for (const a of received) {
    const tutor = await prisma.tutor.findFirst({ where: { deletedAt: null, OR: [{ email: { equals: a.email, mode: "insensitive" } }, { owner: { email: { equals: a.email, mode: "insensitive" } } }] }, select: { slug: true, status: true } });
    const note = tutor
      ? `${url(tutor.slug)}\nOne profile per tutor: this application is recorded on the existing profile (closed ${new Date().toISOString().slice(0, 10)}).`
      : a.email.toLowerCase() === "priya.barnwal.766@gmail.com"
        ? "No new profile made: looks like the existing profile https://www.ibgram.com/tutor-profile/priyanka-kumari-ib-igcse-maths-accountancy-tutor/ (Maths and Accountancy, IGCSE). Confirm it is her before linking a login."
        : null;
    console.log(`APP ${a.firstName} ${a.lastName} | ${a.jobTitleSnapshot} -> shortlisted | ${tutor ? `${tutor.slug} (${tutor.status})` : note ? "Priyanka Kumari note" : "NO PROFILE"}`);
    if (!note) throw new Error(`no profile for ${a.email}`);
    if (WRITE) await prisma.jobApplication.update({ where: { id: a.id }, data: { status: "shortlisted", adminNotes: a.adminNotes ? `${a.adminNotes}\n${note}` : note } });
  }

  console.log("by status:", JSON.stringify(await prisma.tutor.groupBy({ by: ["status"], where: { deletedAt: null }, _count: true })));
  console.log("received left:", await prisma.jobApplication.count({ where: { status: "received" } }));
  await prisma.$disconnect();
  if (!WRITE) return;
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": process.env.REVALIDATION_SECRET!.trim() },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", ...touched.map((s) => `/tutor-profile/${s}/`)], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });

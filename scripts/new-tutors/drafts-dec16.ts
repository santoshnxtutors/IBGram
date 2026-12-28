// 16 December: the four self-signup drafts go live, verified, rating 4 (owner's request). Meghna Thakkar stays paused.
// Only what each tutor wrote on the form is used. Nobody's password is touched: the drafts chose their own.
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec16.ts          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/drafts-dec16.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient, type Prisma } from "@prisma/client";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const SOURCE = "scripts/new-tutors/drafts-dec16.ts";

type Fix = {
  slug: string;
  tutor?: Prisma.TutorUpdateInput;
  education?: string;
  levels: Record<string, string>; // "<subject name>|<curriculum>" -> level, replacing what is stored
  addSubject?: { subjectName: string; subjectSlug: string; level: string };
  cairo?: boolean;
};

const FIXES: Fix[] = [
  // Headline, bio and about all say Business Management is SL only; the subject row said HL and SL.
  { slug: "afsana-guliyeva", levels: { "Business Management|IB": "SL" } },
  {
    slug: "sama-soliman",
    tutor: {
      bio: "Sama Soliman is an online English and Biology teacher based in Mansoura, Egypt, with 4 years of experience, teaching IB English A: Language and Literature and IB Biology.",
      about: [
        "Sama Soliman is an English and Biology teacher based in Mansoura, Egypt, with 4 years of experience. Sama teaches IB English A: Language and Literature and IB Biology.",
        "Lessons are online and taught in English. Class times are arranged with each student, and fees are $7 per hour.",
      ].join("\n\n"),
    },
    levels: { "English A: Language and Literature|IB": "DP", "Biology|IB": "DP" },
  },
  { slug: "hanlin-liu", levels: { "MYP Mathematics|IB": "MYP", "PYP Mathematics|IB": "PYP" } },
  {
    // Bio and about were a cover letter addressed to another tutoring company.
    slug: "tamer-kamel",
    tutor: {
      bio: "Tamer Kamel is an online IB DP Arabic A and B tutor, IB examiner and Extended Essay supervisor, with 19 years at an IB-accredited international school in Abu Dhabi.",
      about: [
        "Tamer Kamel is an online IB Arabic tutor teaching IB DP Arabic A: Language and Literature and IB DP Arabic B. Tamer is an IB Diploma Programme examiner for Arabic A and B and supervises Extended Essays.",
        "Tamer has 19 years of continuous experience at an IB-accredited international school in Abu Dhabi, and has worked as Head of the Arabic Department and Arabic Subject Coordinator.",
      ].join("\n\n"),
    },
    education: "Licentiate of Education and Arts (Arabic & Islamic Studies), Ain Shams University, Cairo, 1993",
    levels: { "Arabic B|IB": "DP", "MYP Language and Literature|IB": "MYP" },
    addSubject: { subjectName: "Arabic A: Language and Literature", subjectSlug: "arabic-a-language-and-literature", level: "DP" },
    cairo: true,
  },
];

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const tutors = await Promise.all(FIXES.map((f) => prisma.tutor.findUniqueOrThrow({ where: { slug: f.slug }, include: { profile: true, subjects: true, locations: true, curriculums: true } })));
  if (WRITE) {
    mkdirSync("tmp", { recursive: true });
    writeFileSync(`tmp/drafts-dec16-backup-${Date.now()}.json`, JSON.stringify(tutors, null, 1));
  }
  for (const [i, f] of FIXES.entries()) {
    const t = tutors[i]!;
    for (const key of Object.keys(f.levels)) if (!t.subjects.some((s) => `${s.subjectName}|${s.curriculum}` === key)) throw new Error(`${f.slug}: no subject ${key}`);
    if (typeof f.tutor?.bio === "string" && f.tutor.bio.length > 200) throw new Error(`${f.slug}: bio ${f.tutor.bio.length}c`);
    console.log(`${t.displayName}: ${t.status} -> active | verified ${t.verified} -> true | rating ${t.rating} -> ${t.rating ?? 4} | locations ${t.locations.map((l) => l.cityName).join(", ")}${f.cairo ? " -> Cairo" : ""}`);
    if (!WRITE) continue;

    const verdict = await prisma.$transaction(async (tx) => {
      // Hanlin's text starts "am a Mathematics…": the "I" was lost when it was pasted.
      const about = f.slug === "hanlin-liu" && t.about?.startsWith("am a ") ? { about: `I ${t.about}` } : {};
      await tx.tutor.update({ where: { id: t.id }, data: { ...f.tutor, ...about, status: "active", approved: true, verified: true, rating: t.rating ?? 4 } });
      if (f.education) await tx.tutorProfile.update({ where: { tutorId: t.id }, data: { education: f.education } });
      for (const s of t.subjects) {
        const level = f.levels[`${s.subjectName}|${s.curriculum}`];
        if (level) await tx.tutorSubject.update({ where: { id: s.id }, data: { level } });
      }
      if (f.addSubject) await tx.tutorSubject.createMany({ skipDuplicates: true, data: [{ tutorId: t.id, curriculum: "IB", priority: 0, ...f.addSubject }] });
      const [first, ...extra] = t.locations;
      if (f.cairo) {
        // Typed city "Future", state "Cairo", three times over, once with a street number.
        const state = await tx.state.findFirstOrThrow({ where: { slug: "cairo", country: { code: "EG" } } });
        const city = (await tx.city.findFirst({ where: { slug: "cairo", countryId: state.countryId } }))
          ?? (await tx.city.create({ data: { countryId: state.countryId, stateId: state.id, name: "Cairo", slug: "cairo", timezone: "Africa/Cairo" } }));
        await tx.tutorLocation.deleteMany({ where: { id: { in: extra.map((l) => l.id) } } });
        await tx.tutorLocation.update({ where: { id: first!.id }, data: { cityId: city.id, cityName: city.name, citySlug: city.slug, areaName: "All over Cairo", areaSlug: "all-over-cairo" } });
      }
      await tx.tutorLocation.update({ where: { id: first!.id }, data: { isPrimary: true } });
      const v = await storedProfileVerdict(tx, t.id);
      if (!v?.canPublish) throw new Error(`${f.slug}: ${v?.summary}`); // the console's own Publish rule
      await tx.auditLog.create({
        data: { action: "tutor.resume", entityType: "Tutor", entityId: t.id, metadata: { source: SOURCE, reason: "Owner asked for the four drafts to go live with rating 4." },
          beforeJson: { status: t.status, approved: t.approved, verified: t.verified }, afterJson: { status: "active", approved: true, verified: true } },
      });
      return v;
    }, { timeout: 60_000, maxWait: 20_000 });
    console.log(`  live: https://www.ibgram.com/tutor-profile/${f.slug}/ | ${verdict.percent}% | missing: ${verdict.missing.join(", ") || "nothing"}`);
  }
  console.log("by status:", JSON.stringify(await prisma.tutor.groupBy({ by: ["status"], where: { deletedAt: null }, _count: true })));
  await prisma.$disconnect();
  if (!WRITE) return;

  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": process.env.REVALIDATION_SECRET!.trim() },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", ...FIXES.map((f) => `/tutor-profile/${f.slug}/`)], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });

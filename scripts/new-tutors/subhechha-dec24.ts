// 24 December (owner's request): publish Subhechha Pramanik's draft, verified. The signup split
// "Science (Physics, Chemistry, Biology)" at the commas and left every subject without a level (blocks publishing).
//   npx tsx --env-file=.env scripts/new-tutors/subhechha-dec24.ts          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/subhechha-dec24.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const SOURCE = "scripts/new-tutors/subhechha-dec24.ts";
const SLUG = "subhechha-pramanik-ib-myp-ibdp-maths-science-igcse-tutor";
// "<name>|<curriculum>" -> level, plus a rename where the signup split the name.
const SUBJECTS: Record<string, { level: string; name?: string; slug?: string }> = {
  "MYP Mathematics|IB": { level: "MYP" },
  "MYP Science|IB": { level: "MYP" },
  "IBDP Mathematics Analysis and Approaches HL|IB": { level: "DP" },
  "Mathematics|IGCSE": { level: "IGCSE" },
  "Science (Physics|IGCSE": { level: "IGCSE", name: "Physics", slug: "physics" },
  "Chemistry|IGCSE": { level: "IGCSE" },
  "Biology)|IGCSE": { level: "IGCSE", name: "Biology", slug: "biology" },
};

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const t = await prisma.tutor.findFirstOrThrow({ where: { slug: SLUG, deletedAt: null }, include: { subjects: true, curriculums: true } });
  for (const s of t.subjects) if (!SUBJECTS[`${s.subjectName}|${s.curriculum}`]) throw new Error(`unexpected subject ${s.subjectName}|${s.curriculum}`);
  const addIgcse = !t.curriculums.some((c) => c.curriculum === "IGCSE");
  console.log(`${t.displayName}: ${t.status} -> active, verified ${t.verified} -> true, rating ${t.rating ?? "none"} -> ${t.rating ?? 4} | ${t.subjects.length} levels${addIgcse ? " | + IGCSE curriculum" : ""}`);
  if (!WRITE) return prisma.$disconnect();

  mkdirSync("tmp", { recursive: true });
  writeFileSync(`tmp/subhechha-dec24-backup-${Date.now()}.json`, JSON.stringify(t, null, 1));
  const v = await prisma.$transaction(async (tx) => {
    for (const s of t.subjects) {
      const f = SUBJECTS[`${s.subjectName}|${s.curriculum}`];
      await tx.tutorSubject.update({ where: { id: s.id }, data: { level: f.level, ...(f.name ? { subjectName: f.name, subjectSlug: f.slug } : {}) } });
    }
    if (addIgcse) await tx.tutorCurriculum.create({ data: { tutorId: t.id, curriculum: "IGCSE", isPrimary: false } });
    await tx.tutor.update({ where: { id: t.id }, data: { status: "active", approved: true, verified: true, rating: t.rating ?? 4 } });
    await tx.auditLog.create({ data: { action: "tutor.status", entityType: "Tutor", entityId: t.id, metadata: { source: SOURCE, reason: "Owner asked to publish this profile, verified." }, beforeJson: { status: t.status, approved: t.approved, verified: t.verified, rating: t.rating?.toString() ?? null }, afterJson: { status: "active", approved: true, verified: true, rating: String(t.rating ?? 4) } } });
    return storedProfileVerdict(tx, t.id);
  }, { timeout: 60_000, maxWait: 20_000 });
  console.log(`live: https://www.ibgram.com/tutor-profile/${SLUG}/ | ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
  console.log("by status:", JSON.stringify(await prisma.tutor.groupBy({ by: ["status"], where: { deletedAt: null }, _count: true })));
  await prisma.$disconnect();
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": process.env.REVALIDATION_SECRET!.trim() },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", `/tutor-profile/${SLUG}/`], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });

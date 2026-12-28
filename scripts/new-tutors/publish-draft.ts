// Publish one draft tutor, verified, rating 4. Fills the gaps that keep drafts stuck at ~90%:
// a missing subject level (MYP*/PYP* -> MYP/PYP, other IB -> DP, IGCSE -> IGCSE) and a missing IGCSE curriculum row.
//   npx tsx --env-file=.env scripts/new-tutors/publish-draft.ts <slug>          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/publish-draft.ts <slug> --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { storedProfileVerdict } from "../../src/lib/tutor/publish-gate";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const SLUG = process.argv[2];
const SOURCE = "scripts/new-tutors/publish-draft.ts";
const levelFor = (name: string, curriculum: string) =>
  curriculum === "IGCSE" ? "IGCSE" : /^MYP\b/i.test(name) ? "MYP" : /^PYP\b/i.test(name) ? "PYP" : "DP";

(async () => {
  if (!SLUG || SLUG.startsWith("--")) throw new Error("usage: publish-draft.ts <slug> [--write]");
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const t = await prisma.tutor.findFirstOrThrow({ where: { slug: SLUG, deletedAt: null }, include: { subjects: true, curriculums: true } });
  const levels = t.subjects.filter((s) => !s.level).map((s) => ({ id: s.id, label: `${s.subjectName} (${s.curriculum})`, level: levelFor(s.subjectName, s.curriculum) }));
  const missing = (["IB", "IGCSE"] as const).filter((c) => t.subjects.some((s) => s.curriculum === c) && !t.curriculums.some((x) => x.curriculum === c));
  console.log(`${t.displayName}: ${t.status} -> active, verified ${t.verified} -> true, rating ${t.rating ?? "none"} -> ${t.rating ?? 4}`);
  for (const l of levels) console.log(`  level ${l.label} -> ${l.level}`);
  for (const c of missing) console.log(`  + curriculum ${c}`);
  if (!WRITE) return prisma.$disconnect();

  mkdirSync("tmp", { recursive: true });
  writeFileSync(`tmp/publish-draft-${SLUG}-${Date.now()}.json`, JSON.stringify(t, null, 1));
  const v = await prisma.$transaction(async (tx) => {
    for (const l of levels) await tx.tutorSubject.update({ where: { id: l.id }, data: { level: l.level } });
    for (const c of missing) await tx.tutorCurriculum.create({ data: { tutorId: t.id, curriculum: c, isPrimary: false } });
    await tx.tutor.update({ where: { id: t.id }, data: { status: "active", approved: true, verified: true, rating: t.rating ?? 4 } });
    await tx.auditLog.create({ data: { action: "tutor.status", entityType: "Tutor", entityId: t.id, metadata: { source: SOURCE, reason: "Owner asked to publish this profile, verified." }, beforeJson: { status: t.status, approved: t.approved, verified: t.verified, rating: t.rating?.toString() ?? null }, afterJson: { status: "active", approved: true, verified: true, rating: String(t.rating ?? 4) } } });
    return storedProfileVerdict(tx, t.id);
  }, { timeout: 60_000, maxWait: 20_000 });
  console.log(`live: https://www.ibgram.com/tutor-profile/${SLUG}/ | ${v?.percent}% | missing: ${v?.missing.join(", ") || "nothing"}`);
  await prisma.$disconnect();
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidation-secret": process.env.REVALIDATION_SECRET!.trim() },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility", "seo:sitemap"], paths: ["/tutors/", `/tutor-profile/${SLUG}/`], expireNow: true, reason: SOURCE }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });

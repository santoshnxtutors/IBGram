import { PrismaClient } from "@prisma/client";
import { storedProfileVerdict } from "../src/lib/tutor/publish-gate";

const p = new PrismaClient();

async function main() {
  const tutors = await p.tutor.findMany({
    where: { displayName: { in: ["Aman Chahar", "Teimur Salimov", "Poornima Cv", "Aman Yadav"] } },
    select: {
      id: true, displayName: true, slug: true,
      subjects: { select: { subjectName: true, level: true } },
      _count: { select: { assets: true } },
      avatarUrl: true,
      profile: { select: { languages: true, education: true, metadata: true } },
    },
  });

  for (const t of tutors) {
    console.log(`\n=== ${t.displayName} (${t.slug}) ===`);
    console.log("subjects:", JSON.stringify(t.subjects));
    console.log("assets:", t._count.assets, "| avatarUrl:", t.avatarUrl ? "yes" : "no");
    console.log("languages:", t.profile?.languages);
    console.log("education:", t.profile?.education);
    const meta = t.profile?.metadata as Record<string, unknown> | undefined;
    console.log("modes:", meta?.teachingModes);

    const verdict = await storedProfileVerdict(p, t.id);
    if (verdict) {
      console.log(`\nCompleteness: ${verdict.percent}%`);
      console.log("Missing:", verdict.missing.join(", ") || "nothing");
      for (const f of verdict.fields) {
        console.log(`  ${f.done ? "Y" : "N"} ${f.label}: ${f.earned}/${f.weight}${f.hint ? ` -- ${f.hint}` : ""}`);
      }
    }
  }
  await p.$disconnect();
}

main();

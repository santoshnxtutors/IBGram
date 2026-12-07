/**
 * Seed `SyllabusTopic` from `topics.ts`.
 *
 *   npx tsx scripts/seed-syllabus/seed.ts            # dry run
 *   npx tsx scripts/seed-syllabus/seed.ts --write    # apply
 *
 * ## Why it deactivates rather than deletes
 *
 * A topic is the join key: `attainmentBands()` matches the text a tutor wrote
 * on a lesson note against the text in this table. Deleting a renamed topic
 * would silently orphan every note already written against it, and the student
 * would watch their coverage figure fall for no reason they could see.
 *
 * So a topic that disappears from `topics.ts` is marked `active = false`. It
 * stops counting towards the denominator; the notes that reference it keep
 * meaning what they meant. Re-adding the same text revives the row, which is
 * why the upsert keys on (curriculum, subjectSlug, topic) rather than on an id.
 *
 * ## Why this is not in `database/prisma/seed.ts`
 *
 * That file seeds the fixtures a fresh database needs to boot. This is
 * reference data that gets REVISED — an examining board changes a syllabus
 * every few years — so it needs to be re-runnable against a live database
 * without touching anything else, and it needs a dry run.
 */
import { config } from "dotenv";
import { PrismaClient } from "@prisma/client";

import { SYLLABUS, slugifySubject, variantsOf } from "./topics";

config({ path: ".env" });

const WRITE = process.argv.includes("--write");

type Row = {
  curriculum: string;
  subjectName: string;
  subjectSlug: string;
  topic: string;
  unit: string | null;
  position: number;
};

/**
 * Flatten the nested seed into rows, one set per NAME a tutor might write.
 *
 * `variantsOf()` does the expansion — base name, aliases, and HL/SL where the
 * course has levels. Without it the table is filed under "Mathematics" and
 * production's "IGCSE Maths", "Physics HL" and "Chemistry SL" match nothing.
 */
function rows(): Row[] {
  const out: Row[] = [];
  for (const subject of SYLLABUS) {
    for (const variant of variantsOf(subject)) {
      const subjectSlug = slugifySubject(variant.subjectName);
      let position = 0;
      for (const entry of variant.topics) {
        out.push({
          curriculum: subject.curriculum,
          subjectName: variant.subjectName,
          subjectSlug,
          topic: entry.topic,
          unit: entry.unit,
          // Position is assigned across the whole subject, not per unit, so
          // ordering by it reproduces the syllabus exactly.
          position: (position += 10),
        });
      }
    }
  }
  return out;
}

async function main() {
  const wanted = rows();

  /**
   * A duplicate here would violate the unique index halfway through the run,
   * leaving the table part-seeded. Cheaper to find it in the file.
   */
  const seen = new Map<string, Row>();
  const duplicates: string[] = [];
  for (const row of wanted) {
    const key = `${row.curriculum}/${row.subjectSlug}/${row.topic}`;
    if (seen.has(key)) duplicates.push(key);
    seen.set(key, row);
  }
  if (duplicates.length > 0) {
    console.error("Duplicate topics in topics.ts — fix these first:");
    for (const key of duplicates) console.error("  " + key);
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient();

  const [where] = await prisma.$queryRawUnsafe<{ db: string; schema: string }[]>(
    "select current_database() as db, current_schema() as schema",
  );

  const existing = await prisma.syllabusTopic.findMany({
    select: { id: true, curriculum: true, subjectSlug: true, topic: true, active: true, position: true, unit: true },
  });
  const byKey = new Map(existing.map((row) => [`${row.curriculum}/${row.subjectSlug}/${row.topic}`, row]));

  const toCreate = wanted.filter((row) => !byKey.has(`${row.curriculum}/${row.subjectSlug}/${row.topic}`));
  const toUpdate = wanted.filter((row) => {
    const found = byKey.get(`${row.curriculum}/${row.subjectSlug}/${row.topic}`);
    return found && (!found.active || found.position !== row.position || found.unit !== row.unit);
  });
  const toRetire = existing.filter(
    (row) => row.active && !seen.has(`${row.curriculum}/${row.subjectSlug}/${row.topic}`),
  );

  const subjects = new Set(wanted.map((row) => `${row.curriculum} / ${row.subjectName}`));

  console.log("");
  console.log(`Database : ${where.db} (schema ${where.schema})`);
  console.log(`File     : ${wanted.length} topics across ${subjects.size} subjects`);
  console.log(`In table : ${existing.length}`);
  console.log("");
  console.log(`  create    ${toCreate.length}`);
  console.log(`  update    ${toUpdate.length}`);
  console.log(`  retire    ${toRetire.length}   (active = false, never deleted)`);
  console.log("");

  for (const subject of SYLLABUS) {
    const names = variantsOf(subject);
    const count = wanted.filter(
      (row) =>
        row.curriculum === subject.curriculum &&
        names.some((variant) => slugifySubject(variant.subjectName) === row.subjectSlug),
    ).length;
    console.log(
      `  ${String(count).padStart(4)}  ${subject.curriculum.padEnd(6)} ${subject.subjectName.padEnd(22)} ${names.length} name(s)`,
    );
  }

  if (!WRITE) {
    console.log("");
    console.log("Dry run: nothing was written. Re-run with --write.");
    console.log("");
    await prisma.$disconnect();
    return;
  }

  console.log("");
  // createMany with skipDuplicates: one round trip rather than 400, and the
  // unique index makes a re-run a no-op rather than a pile of duplicates.
  if (toCreate.length > 0) {
    const made = await prisma.syllabusTopic.createMany({ data: toCreate, skipDuplicates: true });
    console.log(`created ${made.count}`);
  }

  for (const row of toUpdate) {
    await prisma.syllabusTopic.update({
      where: {
        curriculum_subjectSlug_topic: {
          curriculum: row.curriculum,
          subjectSlug: row.subjectSlug,
          topic: row.topic,
        },
      },
      data: { active: true, position: row.position, unit: row.unit, subjectName: row.subjectName },
    });
  }
  if (toUpdate.length > 0) console.log(`updated ${toUpdate.length}`);

  if (toRetire.length > 0) {
    await prisma.syllabusTopic.updateMany({
      where: { id: { in: toRetire.map((row) => row.id) } },
      data: { active: false },
    });
    console.log(`retired ${toRetire.length}`);
    for (const row of toRetire) console.log(`  ${row.curriculum} / ${row.subjectSlug} / ${row.topic}`);
  }

  console.log("");
  console.log("Done.");
  console.log("");
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

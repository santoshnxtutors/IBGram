/**
 * After questions are uploaded: do they meet the Concept Room notes? Reads only, changes nothing.
 *
 *   npx tsx scripts/resources/room-sync.ts                      every course that has notes
 *   npx tsx scripts/resources/room-sync.ts <course slug>...     these courses
 */
import { config } from "dotenv";
import { PrismaClient } from "@prisma/client";

import type { SectionIndex } from "../../src/lib/resources/concept-map";
import { syncReport } from "../../src/lib/resources/room-sync";

config();

async function main() {
  const db = new PrismaClient();
  try {
    const rooms = await db.resRoom.findMany({ where: { status: "published", topic: { not: "concept-map" } }, select: { productId: true, topic: true, index: true } });
    const slugs = process.argv.slice(2);
    const courses = await db.resProduct.findMany({ where: slugs.length ? { slug: { in: slugs } } : { id: { in: [...new Set(rooms.map((r) => r.productId))] } }, select: { id: true, slug: true } });
    for (const { id, slug } of courses) {
      const found = await db.resQuestion.findMany({ where: { productId: id, status: "published", mode: { in: ["bank", "mastery"] } }, select: { code: true, topic: true, pattern: true, stem: true, parts: true } });
      const questions = found.map((q) => ({ code: q.code, topic: q.topic, pattern: q.pattern, text: q.pattern ? "" : [q.stem, ...(q.parts as { text?: string }[]).map((p) => p.text ?? "")].join(" ") }));
      const r = syncReport(questions, rooms.filter((x) => x.productId === id).map((x) => ({ topic: x.topic, index: x.index as SectionIndex[] })), slug.startsWith("dp-") ? "d" : "m");
      console.log(`\n${slug}: ${r.linked} of ${r.total} questions open from a question type in the notes`);
      console.log(`  no type tag: ${r.untagged.length}`);
      for (const u of r.untagged.slice(0, 15)) console.log(`    ${u.code} ${u.topic} → ${u.suggest ?? "read it and choose"}`);
      console.log("  write next (questions waiting ÷ parts to write):");
      for (const n of r.next.slice(0, 15)) console.log(`    ${n.value}  ${n.topic}  ${n.pattern ?? "no notes yet"}  ${n.waiting} questions`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

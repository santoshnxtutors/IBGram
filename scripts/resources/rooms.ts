/**
 * Check, and optionally import, Concept Room files (resources-content/rooms/*.json, gitignored: paid content).
 *
 *   npx tsx scripts/resources/rooms.ts <file.json>...           check only, against the suite trees in the database
 *   npx tsx scripts/resources/rooms.ts --write <file.json>...   check everything, then write (nothing is written when one file fails)
 *
 * One file may serve several courses (a DP SL statement that AA and AI share): `at` names each topic, and
 * `links` gives a section the mastery family that drills it there and the bank skills it teaches.
 */
import { readFileSync } from "node:fs";

import { config } from "dotenv";
import { type Prisma, PrismaClient } from "@prisma/client";

import { type Room, roomErrors } from "../../src/lib/resources/room";
import { findTopic, readSuite, skillLeavesOf } from "../../src/lib/resources/suite-tree";

config();

type RoomFile = { format: string; room: Room; at: { suite: string; topic: string; links?: Record<string, { drill?: string; skills?: string[] }> }[] };

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith("--"));
  const db = new PrismaClient();
  const rows: { productId: string; topic: string; room: Room; name: string }[] = [];
  let failed = 0;
  try {
    for (const path of files) {
      const file = JSON.parse(readFileSync(path, "utf8")) as RoomFile;
      const errors = file.format === "ibgram-room/1" ? roomErrors(file.room) : ["not an ibgram-room/1 file"];
      if (!file.at?.length) errors.push("`at` names no topic");
      for (const at of file.at ?? []) {
        const product = await db.resProduct.findUnique({ where: { slug: at.suite }, select: { id: true, content: true } });
        const suite = product && readSuite(product.content);
        const ref = suite && findTopic(suite, at.topic);
        if (!product || !suite || !ref) {
          errors.push(`${at.suite}: no topic ${at.topic}`);
          continue;
        }
        const families = new Set(ref.topic.subtopics.flatMap((s) => [s.slug, ...s.ultras.map((u) => `${s.slug}/${u.slug}`)]));
        const skills = new Set(skillLeavesOf(suite).map((l) => l.path));
        for (const [id, link] of Object.entries(at.links ?? {})) {
          if (!file.room.sections.some((s) => s.id === id)) errors.push(`${at.suite}: no section ${id}`);
          if (link.drill && !families.has(link.drill)) errors.push(`${at.suite} ${id}: no mastery family ${link.drill}`);
          for (const k of link.skills ?? []) if (!skills.has(k)) errors.push(`${at.suite} ${id}: no skill ${k}`);
        }
        rows.push({ productId: product.id, topic: at.topic, name: at.suite, room: { ...file.room, sections: file.room.sections.map((s) => ({ ...s, ...at.links?.[s.id] })) } });
      }
      if (errors.length) failed += 1;
      console.log(`${errors.length ? "✗" : "✓"} ${path}: ${errors.length ? errors.join("; ") : `${file.room.sections.length} sections, ${file.at.length} course(s)`}`);
    }
    if (failed) process.exitCode = 1;
    else if (args.includes("--write")) {
      await db.$transaction(
        rows.map((r) => {
          const content = r.room as unknown as Prisma.InputJsonValue;
          return db.resRoom.upsert({ where: { productId_topic: { productId: r.productId, topic: r.topic } }, create: { productId: r.productId, topic: r.topic, content, status: "published" }, update: { content, status: "published" } });
        }),
      );
      console.log(`Written: ${rows.map((r) => `${r.name} ${r.topic}`).join(", ")}`);
    }
  } finally {
    await db.$disconnect();
  }
}

void main();

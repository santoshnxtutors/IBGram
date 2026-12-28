/**
 * Check, and optionally import, Concept Room files (resources-content/rooms/*.json, gitignored: paid content).
 *
 *   npx tsx scripts/resources/rooms.ts <file.json>...           check only, against the suite trees in the database
 *   npx tsx scripts/resources/rooms.ts --write <file.json>...   check everything, then write (nothing is written when one file fails)
 *
 * One file may serve several courses (a DP SL statement that AA and AI share): `at` names each topic, and
 * `links` gives a section the mastery family that drills it there and the bank skills it teaches.
 *
 * A concept map ("ibgram-map/1") is written once per course it names. Give it together with every room: its links
 * are checked against the rooms in the same run, each room's words against the map, and loose ends are listed.
 */
import { readFileSync } from "node:fs";

import { config } from "dotenv";
import { type Prisma, PrismaClient } from "@prisma/client";

import { type ConceptMap, mapErrors, mapGaps, unexplained } from "../../src/lib/resources/concept-map";
import { indexOf, type Room, roomErrors, textsOf } from "../../src/lib/resources/room";
import { findTopic, readSuite, skillLeavesOf } from "../../src/lib/resources/suite-tree";

config();

type MapFile = { format: "ibgram-map/1"; map: ConceptMap };
type RoomFile = { format: string; room: Room; at: { suite: string; topic: string; links?: Record<string, { drill?: string; skills?: string[] }> }[] };

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith("--"));
  const db = new PrismaClient();
  const rows: { productId: string; topic: string; content: unknown; index: unknown; name: string }[] = [];
  const read = files.map((path) => ({ path, file: JSON.parse(readFileSync(path, "utf8")) as RoomFile | MapFile }));
  const isMap = (f: RoomFile | MapFile): f is MapFile => f.format === "ibgram-map/1";
  const map = read.map((r) => r.file).find(isMap)?.map ?? null;
  const rooms = read.map((r) => r.file).filter((f): f is RoomFile => !isMap(f));
  let failed = 0;
  // A course is a large row, and several files name the same one: read it once.
  const courses = new Map<string, Promise<{ id: string; content: unknown } | null>>();
  const courseOf = (slug: string) => {
    if (!courses.has(slug)) courses.set(slug, db.resProduct.findUnique({ where: { slug }, select: { id: true, content: true } }));
    return courses.get(slug)!;
  };
  try {
    for (const { path, file } of read) {
      if (isMap(file)) {
        const errors = mapErrors(file.map);
        const suites = [...new Set(file.map.concepts.flatMap((c) => (c.at ?? []).map((p) => p.suite)))];
        for (const slug of suites) {
          const product = await courseOf(slug);
          const suite = product && readSuite(product.content);
          if (!product || !suite) {
            errors.push(`no course ${slug}`);
            continue;
          }
          for (const c of file.map.concepts) for (const p of c.at ?? []) if (p.suite === slug) {
            if (!findTopic(suite, p.topic)) errors.push(`${c.id}: ${slug} has no topic ${p.topic}`);
            const room = rooms.find((r) => r.at.some((a) => a.suite === slug && a.topic === p.topic));
            if (p.section && !room?.room.sections.some((s) => s.id === p.section)) errors.push(`${c.id}: no section ${p.section} in ${p.topic}`);
          }
          rows.push({ productId: product.id, topic: "concept-map", name: slug, content: file.map, index: [] });
        }
        if (errors.length) failed += 1;
        console.log(`${errors.length ? "✗" : "✓"} ${path}: ${errors.length ? errors.join("; ") : `${file.map.concepts.length} ideas, ${suites.length} course(s)`}`);
        for (const gap of mapGaps(file.map)) console.log(`  gap · ${gap}`);
        continue;
      }
      const errors = file.format === "ibgram-room/1" ? roomErrors(file.room) : ["not an ibgram-room/1 file"];
      if (!file.at?.length) errors.push("`at` names no topic");
      for (const at of file.at ?? []) {
        const product = await courseOf(at.suite);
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
        const room = { ...file.room, sections: file.room.sections.map((s) => ({ ...s, ...at.links?.[s.id] })) };
        rows.push({ productId: product.id, topic: at.topic, name: at.suite, content: room, index: indexOf(room) });
      }
      if (errors.length) failed += 1;
      console.log(`${errors.length ? "✗" : "✓"} ${path}: ${errors.length ? errors.join("; ") : `${file.room.sections.length} sections, ${file.at.length} course(s)`}`);
      if (map) for (const word of unexplained(file.room.sections.flatMap(textsOf), map)) console.log(`  gap · "${word}" is used and not explained`);
    }
    if (failed) process.exitCode = 1;
    else if (args.includes("--write")) {
      await db.$transaction(
        rows.map((r) => {
          const written = { content: r.content as Prisma.InputJsonValue, index: r.index as Prisma.InputJsonValue, status: "published" };
          return db.resRoom.upsert({ where: { productId_topic: { productId: r.productId, topic: r.topic } }, create: { productId: r.productId, topic: r.topic, ...written }, update: written });
        }),
      );
      console.log(`Written: ${rows.map((r) => `${r.name} ${r.topic}`).join(", ")}`);
    }
  } finally {
    await db.$disconnect();
  }
}

void main();

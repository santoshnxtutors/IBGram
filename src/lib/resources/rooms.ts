import "server-only";

import { prisma } from "@/lib/db";

import type { ConceptMap, SectionIndex } from "./concept-map";
import type { Room } from "./room";

/** The course's concept map is kept beside its rooms, under this name instead of a topic path. */
export const MAP_TOPIC = "concept-map";

const contentOf = async (productId: string, topic: string) => (await prisma.resRoom.findFirst({ where: { productId, topic, status: "published" }, select: { content: true } }))?.content ?? null;

/** One topic's published room, or null. */
export const roomOf = async (productId: string, topic: string) => (await contentOf(productId, topic)) as unknown as Room | null;

/** The course's concept map, or null. A room still opens when there is none. */
export const mapOf = async (productId: string) => (await contentOf(productId, MAP_TOPIC)) as unknown as ConceptMap | null;

/** Which topics have a room, and what each section teaches; never the text. Rooms are an extra: a course still opens when they cannot be read. */
export async function roomIndex(productId: string): Promise<Map<string, SectionIndex[]>> {
  try {
    const rows = await prisma.resRoom.findMany({ where: { productId, status: "published", topic: { not: MAP_TOPIC } }, select: { topic: true, index: true } });
    return new Map(rows.map((r) => [r.topic, r.index as unknown as SectionIndex[]]));
  } catch {
    return new Map();
  }
}

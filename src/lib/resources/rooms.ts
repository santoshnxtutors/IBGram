import "server-only";

import { prisma } from "@/lib/db";

import { sectionsBySkill, type Room } from "./room";

/** One topic's published room, or null. */
export async function roomOf(productId: string, topic: string): Promise<Room | null> {
  const row = await prisma.resRoom.findFirst({ where: { productId, topic, status: "published" }, select: { content: true } });
  return (row?.content as unknown as Room | undefined) ?? null;
}

/** Which topics have a room, and which section teaches each bank skill. Rooms are an extra: a course still opens when they cannot be read. */
export async function roomIndex(productId: string, extended: boolean): Promise<Map<string, Record<string, string>>> {
  try {
    const rows = await prisma.resRoom.findMany({ where: { productId, status: "published" }, select: { topic: true, content: true } });
    return new Map(rows.map((r) => [r.topic, sectionsBySkill(r.content as unknown as Room, extended)]));
  } catch {
    return new Map();
  }
}

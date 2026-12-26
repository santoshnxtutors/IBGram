import "server-only";

import { prisma } from "@/lib/db";

import { SAVED_KINDS, type SavedKind } from "./review-plan";

/**
 * "My list" rows (ResSaved): what a student kept, and the reviews of their mistakes. A row belongs to
 * one student in one course; the actions check the question or topic is theirs to open before
 * anything is written.
 */

export type SavedRow = { kind: SavedKind; ref: string; remindAt: Date | null; smart: boolean; step: number; doneAt: Date | null };

const pick = { kind: true, ref: true, remindAt: true, smart: true, step: true, doneAt: true } as const;

/** More than this in one course is a list nobody works through, or a script. */
export const SAVED_MAX = 500;
export const SAVED_FULL = `Your list holds ${SAVED_MAX} items. Remove some you have finished with, then save this one.`;

const isKind = (kind: string): kind is SavedKind => (SAVED_KINDS as readonly string[]).includes(kind);

export async function savedOf(userId: string, productId: string): Promise<SavedRow[]> {
  const rows = await prisma.resSaved.findMany({ where: { userId, productId }, orderBy: { createdAt: "desc" }, select: pick });
  return rows.filter((r): r is SavedRow => isKind(r.kind));
}

export async function savedItem(userId: string, productId: string, kind: SavedKind, ref: string): Promise<SavedRow | null> {
  const row = await prisma.resSaved.findUnique({ where: { userId_productId_kind_ref: { userId, productId, kind, ref } }, select: pick });
  return row ? { ...row, kind } : null;
}

/** Write one item. A new time to come back also clears "already reminded". False: the list is full. */
export async function keepItem(
  at: { userId: string; productId: string; slug: string; kind: SavedKind; ref: string },
  plan: { remindAt: Date | null; smart: boolean; step: number; done?: boolean },
): Promise<boolean> {
  const { userId, productId, slug, kind, ref } = at;
  const where = { userId_productId_kind_ref: { userId, productId, kind, ref } };
  const data = { slug, remindAt: plan.remindAt, remindedAt: null, smart: plan.smart, step: plan.step, doneAt: plan.done ? new Date() : null };
  const existing = await prisma.resSaved.findUnique({ where, select: { id: true } });
  // Reviews of mistakes are never refused: there are only as many as the student has mistakes.
  if (!existing && kind !== "mistake" && (await prisma.resSaved.count({ where: { userId, productId, kind: { not: "mistake" } } })) >= SAVED_MAX) return false;
  await prisma.resSaved.upsert({ where, create: { userId, productId, kind, ref, ...data }, update: data });
  return true;
}

export async function dropItem(userId: string, productId: string, kind: SavedKind, ref: string): Promise<void> {
  await prisma.resSaved.deleteMany({ where: { userId, productId, kind, ref } });
}

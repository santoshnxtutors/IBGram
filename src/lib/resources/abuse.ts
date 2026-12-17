import "server-only";

import { prisma } from "@/lib/db";
import { sharedLimit } from "@/lib/rate-limit-shared";

/**
 * Guards against the ways paid content leaks:
 *
 *  - one login used by a whole class: devices per account are counted and
 *    shown to the teacher and to staff (the watermark names the account on
 *    every page, so a photo of a screen points back to it);
 *  - copying the bank out: questions are served a set at a time, with a
 *    ceiling per account per hour that real practice never reaches;
 *  - churning seats round a class, or spamming invitations and join links.
 */

/** Calls that send question sets to the browser: 120 an hour is far past any real student. */
export const questionLimit = sharedLimit("res-questions", 120, 60 * 60_000);
export const inviteLimit = sharedLimit("res-invite", 30, 60 * 60_000);
export const joinLimit = sharedLimit("res-join", 20, 60 * 60_000);

export const TOO_FAST = "You are moving faster than any student can practise. Take a short break and try again in a few minutes.";

/** Above this many devices in 30 days a login is flagged as possibly shared. */
export const DEVICE_FLAG = 4;

/** A device, roughly: the browser string plus the network's first three IP blocks. Coarse on purpose; this flags, it never blocks. */
export function deviceKey(userAgent: string | null, ip: string | null): string {
  const ua = (userAgent ?? "").replace(/\d+(\.\d+)+/g, "").slice(0, 120);
  const net = (ip ?? "").includes(":") ? (ip ?? "").split(":").slice(0, 3).join(":") : (ip ?? "").split(".").slice(0, 3).join(".");
  return `${ua}|${net}`;
}

/** Distinct devices each account signed in from in the last 30 days. */
export async function devicesOf(userIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (userIds.length === 0) return out;
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await prisma.session.findMany({ where: { userId: { in: userIds }, createdAt: { gte: since } }, select: { userId: true, userAgent: true, ipAddress: true } }).catch(() => []);
  const sets = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = sets.get(r.userId) ?? new Set<string>();
    set.add(deviceKey(r.userAgent, r.ipAddress));
    sets.set(r.userId, set);
  }
  for (const [id, set] of sets) out.set(id, set.size);
  return out;
}

import { prisma } from "@/lib/db";

/**
 * email -> a free username: the part before the @, lowercased, letters and
 * digits only, numbered until unused.
 *
 * Still copied privately in src/lib/students.ts, /admin/api/accounts,
 * /admin/api/tutor-applications/[id]/login and /admin/api/tutors/[id]/login.
 */
export async function uniqueUsername(seed: string, fallback: string): Promise<string> {
  const base = seed.split("@")[0].toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || fallback;
  let username = base;
  let attempt = 1;
  while (await prisma.user.findUnique({ where: { username }, select: { id: true } })) {
    attempt += 1;
    username = `${base}${attempt}`;
  }
  return username;
}

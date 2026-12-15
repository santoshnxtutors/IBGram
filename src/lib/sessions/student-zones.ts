import { prisma } from "@/lib/db";
import { isValidTimeZone } from "@/lib/sessions/timezone";

export type ZoneSource = "device" | "chosen";

const ids = (userIds: Array<string | null | undefined>) => [...new Set(userIds.filter((id): id is string => Boolean(id)))];

/**
 * The zone each person saved (`UserTimezone`): picked on their account page, or
 * read from their own browser on the dashboard.
 *
 * Never throws. A missing table (before the deploy's `db push`) or a failed
 * read is "not known", and every caller already handles not known.
 */
export async function savedZones(userIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const zones = new Map<string, string>();
  const wanted = ids(userIds);
  if (wanted.length === 0) return zones;
  try {
    const rows = await prisma.userTimezone.findMany({
      where: { userId: { in: wanted } },
      select: { userId: true, timezone: true },
    });
    for (const row of rows) if (isValidTimeZone(row.timezone)) zones.set(row.userId, row.timezone);
  } catch {
    // Not known.
  }
  return zones;
}

/** One person's saved zone and where it came from, or null. */
export async function loadMyZone(userId: string): Promise<{ zone: string; source: ZoneSource } | null> {
  try {
    const row = await prisma.userTimezone.findUnique({ where: { userId }, select: { timezone: true, source: true } });
    if (!row || !isValidTimeZone(row.timezone)) return null;
    return { zone: row.timezone, source: row.source === "chosen" ? "chosen" : "device" };
  } catch {
    return null;
  }
}

/**
 * Save a person's zone. A "device" read never replaces a zone they chose
 * themselves: a VPN or a borrowed laptop must not move a family's clock.
 * Returns false when nothing could be written.
 */
export async function saveZone(userId: string, zone: string, source: ZoneSource): Promise<boolean> {
  if (!isValidTimeZone(zone)) return false;
  try {
    const existing = await prisma.userTimezone.findUnique({ where: { userId }, select: { timezone: true, source: true } });
    if (existing && source === "device" && existing.source === "chosen") return true;
    if (existing && existing.timezone === zone && existing.source === source) return true;
    await prisma.userTimezone.upsert({
      where: { userId },
      create: { userId, timezone: zone, source },
      update: { timezone: zone, source },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Which zone each student is in, as far as the data knows.
 *
 * In order: the zone they saved (`savedZones`), the zone they picked for their
 * contact window (`StudentProfile.contactTimezone`), and their profile city
 * matched against `City.timezone`.
 *
 * A student with none of these is ABSENT from the map, never defaulted: a
 * caller that needs a zone asks the tutor for one instead of quietly showing a
 * family in Lisbon the time in India.
 *
 * Never throws. A failed read means "not known".
 */
export async function studentZones(userIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = ids(userIds);
  const zones = await savedZones(wanted);
  const rest = wanted.filter((id) => !zones.has(id));
  if (rest.length === 0) return zones;

  try {
    const profiles = await prisma.studentProfile.findMany({
      where: { userId: { in: rest } },
      select: { userId: true, city: true, contactTimezone: true },
    });

    const needCity = profiles.filter((p) => !(p.contactTimezone && isValidTimeZone(p.contactTimezone)));
    const cityNames = [...new Set(needCity.map((p) => p.city.trim()).filter(Boolean))];
    // An OR of case-insensitive `equals`, not `in` with a mode: whether `in`
    // folds case is a provider detail, and the failure would be silent.
    const cities =
      cityNames.length > 0
        ? await prisma.city.findMany({
            where: { OR: cityNames.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
            select: { name: true, timezone: true },
          })
        : [];
    const byCity = new Map(cities.map((city) => [city.name.trim().toLowerCase(), city.timezone]));

    for (const profile of profiles) {
      const zone = [profile.contactTimezone, byCity.get(profile.city.trim().toLowerCase())].find(
        (candidate): candidate is string => Boolean(candidate) && isValidTimeZone(candidate!),
      );
      if (zone) zones.set(profile.userId, zone);
    }
  } catch {
    // Unknown rather than a broken page.
  }
  return zones;
}

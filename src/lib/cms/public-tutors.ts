import "server-only";
import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/db";
import { CACHE_TAGS, tutorTag } from "@/lib/cache/cache-tags";
import { cachedQuery, TAGGED_DATA_REVALIDATE } from "@/lib/cache/cached-query";
import { normaliseImageUrl } from "@/lib/media-url";
import { matchRenamedTutorSlug } from "./renamed-tutor-slug";
import {
  parseTutorCountries,
  parseTutorModes,
  parseTutorQualifications,
  type Tutor,
  type TutorFaq,
  type TutorLocation as StaticTutorLocation,
} from "@/lib/tutor-data";

type AnyTutorId = Tutor["id"];

const CURRENCY_SYMBOLS: Record<string, string> = { INR: "₹", USD: "$", EUR: "€" };

/** Parse the Tutor.faqs JSON column into a clean TutorFaq[]. */
function parsePublicFaqs(value: unknown): TutorFaq[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((f): f is { question?: unknown; answer?: unknown } => typeof f === "object" && f !== null)
    .map((f) => ({ question: String(f.question ?? ""), answer: String(f.answer ?? "") }))
    .filter((f) => f.question.trim() && f.answer.trim());
}

function uniq<T>(values: Array<T | null | undefined>): T[] {
  return [...new Set(values.filter((v): v is T => v !== null && v !== undefined && v !== ""))];
}

/** True for transient DB pool / connection errors worth retrying. */
function isTransientDbError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("too many database connections") ||
    msg.includes("remaining connection slots") ||
    msg.includes("timed out fetching a new connection") ||
    msg.includes("connection terminated") ||
    msg.includes("can't reach database server") ||
    msg.includes("server has closed the connection") ||
    msg.includes("unable to start a transaction") ||
    msg.includes("p1001") ||
    msg.includes("p1002") ||
    msg.includes("p2024") ||
    msg.includes("p2028") ||
    msg.includes("p2037")
  );
}

/** Retry a DB read a few times so a transient pool blip doesn't blank the page. */
async function queryWithRetry<T>(op: () => Promise<T>, attempts = 3, baseMs = 300): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await op();
    } catch (err) {
      lastErr = err;
      if (!isTransientDbError(err) || attempt === attempts - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, baseMs * 2 ** attempt));
    }
  }
  throw lastErr;
}

/**
 * Normalise an avatar URL stored in DB so `<img src>` always works:
 * - empty / null → ""
 * - already absolute (http*) → unchanged
 * - legacy `/uploads/<key>` static path → rewritten to `/api/media/<key>`
 *   so the route handler serves the file (avoids Turbopack dev manifest gap)
 * - already starts with `/` → unchanged
 * - missing leading slash → prepend "/"
 */
// Lives in @/lib/media-url so the chat service can use it without pulling in
// this module's "server-only" marker. Re-exported here for existing importers.
export { normaliseImageUrl };

/**
 * "Visible" = NOT soft-deleted AND status is 'active' (i.e. Published) AND
 * approved. Drafts / paused / archived tutors stay invisible on the public site.
 */
const PUBLIC_TUTOR_WHERE = { deletedAt: null, status: "active", approved: true } as const;

/** Public tutor rows with everything mapPrismaToTutor reads. */
function findPublicTutorRows(where: { OR?: Array<{ id: string } | { slug: string }> } = {}) {
  return prisma.tutor.findMany({
    where: { ...PUBLIC_TUTOR_WHERE, ...where },
    include: {
      profile: true,
      subjects: true,
      curriculums: true,
      locations: {
        /**
         * `isPrimary` first, then the old ordering, then `id`.
         *
         * The previous ordering was `priority` alone — and `priority`
         * defaults to 0 on every row, so any tutor with more than one
         * location was a TIE. Postgres is free to return tied rows in
         * any order, which is why a profile could say Gurgaon on one
         * load and something else on the next, and why an operator
         * editing the city saw no change: they had edited a row that
         * was not the one being read.
         *
         * `id` last makes the result deterministic even for a tutor
         * whose rows somehow all look identical.
         */
        orderBy: [
          { isPrimary: "desc" },
          { priority: "asc" },
          { createdAt: "asc" },
          { id: "asc" },
        ],
      },
      _count: { select: { reviews: { where: { status: "published" } } } },
    },
    orderBy: [{ rating: "desc" }, { displayName: "asc" }],
  });
}

type PublicTutorRow = Awaited<ReturnType<typeof findPublicTutorRows>>[number];

let rosterInFlight: Promise<PublicTutorRow[]> | null = null;

/**
 * Every public tutor row, one query in flight per process.
 *
 * unstable_cache does not merge concurrent misses: after a tutor-list refresh
 * every page regenerating at once ran its own full-roster query (5 relation
 * includes) on the 3-connection pool the dashboards and Studio also use.
 * Callers that arrive while a query is running share it.
 */
export function queryPublicTutorRoster(): Promise<PublicTutorRow[]> {
  rosterInFlight ??= queryWithRetry(() => findPublicTutorRows()).finally(() => {
    rosterInFlight = null;
  });
  return rosterInFlight;
}

/**
 * Read all visible tutors from Prisma and map them onto the legacy `Tutor`
 * shape the existing TutorsClient / TutorCard / tutor-profile components
 * already understand. Returns null if the DB is unreachable (never cached).
 * Returns [] when the DB is reachable but no public tutors are published.
 */
export const getPublicTutorsFromDb = cachedQuery(
  async (): Promise<Tutor[] | null> =>
    (await queryPublicTutorRoster())
      .filter((row) => row.showInDirectory !== false)
      .map(mapPrismaToTutor),
  ["public-tutors-from-db"],
  { tags: [CACHE_TAGS.tutors], revalidate: TAGGED_DATA_REVALIDATE },
  null,
);

/**
 * One public tutor by id or slug, for /tutor-profile/<idOrSlug>/.
 *
 * The profile used to load the whole roster (762 KB, parsed on every cache hit)
 * and search it, twice per view. Null means no such public tutor. A database
 * failure THROWS, and is not cached: the page must fail (and ISR keep serving
 * the last good copy) rather than answer "not found" for a real tutor.
 */
export function getPublicTutor(idOrSlug: string): Promise<Tutor | null> {
  return unstable_cache(
    async () => {
      const [row] = await queryWithRetry(() => findPublicTutorRows({ OR: [{ id: idOrSlug }, { slug: idOrSlug }] }));
      return row ? mapPrismaToTutor(row) : null;
    },
    ["public-tutor", idOrSlug],
    { tags: [CACHE_TAGS.tutors, tutorTag(idOrSlug)], revalidate: TAGGED_DATA_REVALIDATE },
  )();
}

/**
 * Where a profile URL that no longer resolves should go: the same tutor's
 * current slug, or null. Only called after `getPublicTutor` found nothing, so
 * a failure here answers null and the page stays the 404 it already was.
 */
export const findRenamedTutorSlug = cachedQuery(
  async (requested: string): Promise<string | null> => {
    const rows = await prisma.tutor.findMany({
      where: PUBLIC_TUTOR_WHERE,
      select: { slug: true, displayName: true },
    });
    return matchRenamedTutorSlug(requested, rows);
  },
  ["public-tutor-renamed-slug"],
  { tags: [CACHE_TAGS.tutors], revalidate: TAGGED_DATA_REVALIDATE },
  null,
);

export function mapPrismaToTutor(row: Awaited<ReturnType<typeof prisma.tutor.findMany>>[number] & {
  _count: { reviews: number };
  profile: { education: string | null; methodology: string | null; successRate: string | null; responseTime: string | null; availabilityText: string | null; languages: string[]; tags: string[]; metadata?: unknown } | null;
  subjects: Array<{ subjectName: string; curriculum: string; level: string | null }>;
  curriculums: Array<{ curriculum: string; programme: string | null }>;
  locations: Array<{
    cityName: string; citySlug: string; areaName: string | null; areaSlug: string | null;
    sectorName: string | null; sectorSlug: string | null;
    societyName: string | null; societySlug: string | null;
    nearbySchoolName: string | null; nearbySchoolSlug: string | null;
    homeTutoringAvailable: boolean; onlineTutoringAvailable: boolean; hybridTutoringAvailable: boolean;
    serviceRadiusKm: number | null; notes: string | null;
    /** Optional so a caller that built this shape before the column existed still compiles. */
    isPrimary?: boolean;
  }>;
}): Tutor {
  const ibSubjects = row.subjects.filter((s) => s.curriculum === "IB").map((s) => s.subjectName);
  const igcseSubjects = row.subjects.filter((s) => s.curriculum === "IGCSE").map((s) => s.subjectName);
  const subjectLevels = uniq(row.subjects.map((s) => s.level));
  const ibProgrammes = uniq(
    row.curriculums.filter((c) => c.curriculum === "IB").map((c) => c.programme),
  ) as Array<"PYP" | "MYP" | "DP">;
  // Derive from the subjects a tutor actually teaches as well as their curriculum rows.
  // Curriculum rows exist mainly to carry IB programmes (PYP/MYP/DP), so a tutor with
  // IGCSE subjects but only an IB curriculum row used to be labelled "IB" and was then
  // filtered out of the IGCSE page entirely, which silently hid that whole section.
  const curriculumKinds = uniq([
    ...row.curriculums.map((c) => c.curriculum),
    ...row.subjects.map((s) => s.curriculum),
  ]).filter((kind): kind is "IB" | "IGCSE" => kind === "IB" || kind === "IGCSE");
  const curriculumLabel: Tutor["curriculum"] =
    curriculumKinds.length === 2 ? "Both" : curriculumKinds[0] ?? "IB";
  /**
   * The primary location, explicitly.
   *
   * `locations` is already sorted `isPrimary` first, so `[0]` is correct —
   * but it is read through `find` as well, so a future caller that reorders
   * the array cannot silently change which city a tutor appears to be in.
   * Falls back to the first row for tutors created before the flag existed
   * (the migration backfills them, so this is belt and braces).
   */
  const primaryLoc = row.locations.find((loc) => loc.isPrimary) ?? row.locations[0];
  const subject = ibSubjects[0] ?? igcseSubjects[0] ?? row.headline ?? "Tuition";
  const grade =
    subjectLevels[0] ??
    (curriculumKinds.includes("IB") ? "IB DP" : curriculumKinds.includes("IGCSE") ? "IGCSE" : "");

  const locations: StaticTutorLocation[] = row.locations.map((loc) => ({
    cityName: loc.cityName,
    citySlug: loc.citySlug,
    areaName: loc.areaName ?? undefined,
    areaSlug: loc.areaSlug ?? undefined,
    sectorName: loc.sectorName ?? undefined,
    sectorSlug: loc.sectorSlug ?? undefined,
    societyName: loc.societyName ?? undefined,
    societySlug: loc.societySlug ?? undefined,
    nearbySchoolName: loc.nearbySchoolName ?? undefined,
    nearbySchoolSlug: loc.nearbySchoolSlug ?? undefined,
    homeTutoringAvailable: loc.homeTutoringAvailable,
    onlineTutoringAvailable: loc.onlineTutoringAvailable,
    hybridTutoringAvailable: loc.hybridTutoringAvailable,
    serviceRadiusKm: loc.serviceRadiusKm ?? undefined,
    notes: loc.notes ?? undefined,
    isActive: true,
  }));

  return {
    id: row.id as unknown as AnyTutorId,
    slug: row.slug,
    name: row.displayName,
    subject,
    grade,
    rating: Number(row.rating ?? 0),
    reviews: row._count.reviews,
    experience: row.experienceYears ? `${row.experienceYears} Yrs` : "",
    bio: row.bio ?? "",
    about: row.about ?? "",
    rate: row.hourlyRate ? `${CURRENCY_SYMBOLS[row.currency] ?? `${row.currency} `}${Number(row.hourlyRate)}/hr` : "",
    image: normaliseImageUrl(row.avatarUrl),
    tags: row.profile?.tags ?? [],
    accent: "bg-primary/10 text-primary border-primary/20",
    education: row.profile?.education ?? "",
    successRate: row.profile?.successRate ?? "",
    availability: row.profile?.availabilityText ?? "",
    responseTime: row.profile?.responseTime ?? "",
    methodology: row.profile?.methodology ?? "",
    curriculum: curriculumLabel,
    faqs: parsePublicFaqs(row.faqs),
    qualifications: parseTutorQualifications(row.profile?.metadata),
    displayModes: parseTutorModes(row.profile?.metadata),
    countriesCovered: parseTutorCountries(row.profile?.metadata),
    showInDirectory: row.showInDirectory,

    // Enriched fields used by the matching engine
    isActive: row.status === "active",
    verified: row.verified,
    approved: row.approved,
    recentlyActive: undefined,
    curriculums: curriculumKinds,
    ibProgrammes,
    igcseSubjects,
    ibSubjects,
    subjectLevels,
    examBoards: [],
    primaryCity: primaryLoc?.cityName ?? "",
    primaryCitySlug: primaryLoc?.citySlug ?? "",
    stateName: "",
    countryName: "India",
    availableCities: uniq(row.locations.map((l) => l.cityName)),
    availableCitySlugs: uniq(row.locations.map((l) => l.citySlug)),
    availableAreas: uniq(row.locations.map((l) => l.areaName)),
    availableAreaSlugs: uniq(row.locations.map((l) => l.areaSlug)),
    availableSectors: uniq(row.locations.map((l) => l.sectorName)),
    availableSectorSlugs: uniq(row.locations.map((l) => l.sectorSlug)),
    availableSocieties: uniq(row.locations.map((l) => l.societyName)),
    availableSocietySlugs: uniq(row.locations.map((l) => l.societySlug)),
    nearbySchools: uniq(row.locations.map((l) => l.nearbySchoolName)),
    nearbySchoolSlugs: uniq(row.locations.map((l) => l.nearbySchoolSlug)),
    serviceRadiusKm: primaryLoc?.serviceRadiusKm ?? undefined,
    homeTutoringAvailable: primaryLoc?.homeTutoringAvailable ?? false,
    onlineTutoringAvailable: primaryLoc?.onlineTutoringAvailable ?? true,
    hybridTutoringAvailable: primaryLoc?.hybridTutoringAvailable ?? false,
    travelNotes: primaryLoc?.notes ?? "",
    locationAvailabilityNotes: row.profile?.availabilityText ?? "",
    locations,
  };
}

export type PublicTutorProfileSitemapEntry = {
  slug: string;
  lastModified: Date;
  /** Name and lead subject (IB first, as on the profile), for the profile's "Similar tutors" links. */
  name: string;
  subject: string;
};

export const getPublicTutorProfileSitemapEntries = cachedQuery(
  async (): Promise<PublicTutorProfileSitemapEntry[]> => {
    const rows = await prisma.tutor.findMany({
      where: { ...PUBLIC_TUTOR_WHERE, showInDirectory: true },
      select: {
        slug: true,
        updatedAt: true,
        displayName: true,
        headline: true,
        bio: true,
        about: true,
        subjects: { select: { subjectName: true, curriculum: true } },
      },
      orderBy: [{ rating: "desc" }, { displayName: "asc" }],
    });

    return rows
      .filter((row) => row.slug && countProfileWords(row) >= 35)
      .map((row) => ({
        slug: row.slug,
        lastModified: row.updatedAt,
        name: row.displayName,
        subject: (row.subjects.find((s) => s.curriculum === "IB") ?? row.subjects[0])?.subjectName ?? "",
      }));
  },
  ["public-tutor-profile-sitemap-entries"],
  { tags: [CACHE_TAGS.tutors], revalidate: TAGGED_DATA_REVALIDATE },
  [],
);

function countProfileWords(row: {
  displayName: string;
  headline: string | null;
  bio: string | null;
  about: string | null;
  subjects: Array<{ subjectName: string }>;
}): number {
  return [row.displayName, row.headline, row.bio, row.about, ...row.subjects.map((subject) => subject.subjectName)]
    .filter(Boolean)
    .join(" ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

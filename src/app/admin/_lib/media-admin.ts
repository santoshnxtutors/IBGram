import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { PRIVATE_UPLOAD_ROOTS } from "@/lib/uploads-privacy";
import {
  HEAVY_BYTES,
  HEAVY_WIDTH,
  UNFILED,
  altVerdict,
  folderOfKey,
  isListableAsset,
  usageTotal,
  weightVerdict,
  type AltVerdict,
  type WeightVerdict,
} from "@/lib/media/assets";

import { isUnmigratedSchemaError } from "./access";

/**
 * Everything the media library reads.
 *
 * Three things here are not obvious and are the point of the file:
 *
 *   1. **Private uploads are excluded twice.** Once in SQL, so pagination and
 *      the totals are right, and once in TypeScript with `isListableAsset`,
 *      which is the authority. The SQL clause is an optimisation; if the two
 *      ever disagree the TypeScript wins and the page says how many rows it
 *      dropped, because a silently shorter list is how a privacy rule rots.
 *   2. **Usage is counted from foreign keys**, which is exact for every place
 *      that stores an asset ID, and from one bounded text sweep, which is not.
 *      `UNSCANNED_REFERENCE_SOURCES` names what neither covers and the orphan
 *      screen prints it, so "unreferenced" is never read as "safe to delete".
 *   3. **Folders are derived from the key**, not from `AssetFolder`. That
 *      table exists and nothing has ever written a row to it.
 */

/** One page of the library. Above this, use the folder filter or search. */
export const MEDIA_PAGE_SIZE = 50;

/**
 * How many content rows the text sweep will read before it gives up.
 *
 * It only ever reads rows that already mention an upload path, so in practice
 * this is nowhere near reached. When it is, `textSweepComplete` goes false and
 * the orphan list refuses to call anything an orphan rather than guessing.
 */
export const TEXT_SWEEP_CAP = 2000;

/**
 * Places an asset URL can hide that nothing here looks at.
 *
 * Printed verbatim on the orphan screen and inside the delete dialog. The JSON
 * content files are the dangerous one: the live site renders several thousand
 * pages out of the shard files under `src/lib/<set>/pages/`, none of which the
 * database knows about, and an image referenced only from one of those would
 * show up here as unreferenced.
 *
 * (Written with angle brackets rather than a glob on purpose — a glob ending
 * in a star followed by a slash closes this comment, which is exactly how the
 * first version of this file failed to compile.)
 */
export const UNSCANNED_REFERENCE_SOURCES = [
  "JSON content files under src/lib (the generated landing pages)",
  "hand-written React pages and components",
  "e-mail templates and anything already sent",
  "Cloudinary transformations of a URL, which do not contain the key verbatim",
] as const;

/** The named foreign keys that point at an Asset, in the order they are shown. */
const USAGE_RELATIONS = {
  blogFeaturedImages: "Blog cover",
  blogOgImages: "Blog share image",
  generatedPageOgImages: "Landing page share image",
  homepageSectionMedia: "Homepage",
  testimonialImages: "Testimonial",
  successStoryImages: "Success story",
  tutorReviewImages: "Review",
  tutorAssets: "Tutor",
  csvImports: "Import file",
} as const;

type UsageKey = keyof typeof USAGE_RELATIONS;

const USAGE_KEYS = Object.keys(USAGE_RELATIONS) as UsageKey[];

/** Written out rather than derived, so Prisma type-checks the field names. */
const USAGE_SELECT = {
  blogFeaturedImages: true,
  blogOgImages: true,
  generatedPageOgImages: true,
  homepageSectionMedia: true,
  testimonialImages: true,
  successStoryImages: true,
  tutorReviewImages: true,
  tutorAssets: true,
  csvImports: true,
} as const;

/** The same relations, as "nothing points at this". */
const NO_FOREIGN_KEYS: Prisma.AssetWhereInput = {
  blogFeaturedImages: { none: {} },
  blogOgImages: { none: {} },
  generatedPageOgImages: { none: {} },
  homepageSectionMedia: { none: {} },
  testimonialImages: { none: {} },
  successStoryImages: { none: {} },
  tutorReviewImages: { none: {} },
  tutorAssets: { none: {} },
  csvImports: { none: {} },
};

export type MediaView = "all" | "alt-missing" | "orphans" | "heavy";

export type MediaRow = {
  id: string;
  filename: string;
  key: string;
  url: string;
  provider: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altText: string | null;
  folder: string;
  createdAt: Date;
  alt: AltVerdict;
  /** Costing page weight for nothing — reported, never re-encoded. */
  weight: WeightVerdict;
  /** Label → count, foreign keys only. */
  usage: Record<string, number>;
  usageCount: number;
  /** True when the asset's key was found in page, blog or homepage body text. */
  referencedInText: boolean;
};

export type MediaLibrary = {
  rows: MediaRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Rows the SQL filter let through and `isListableAsset` then refused. */
  privateHidden: number;
  folders: Array<{ name: string; count: number }>;
  counts: { all: number; altMissing: number; orphans: number; heavy: number };
  /** False when the text sweep hit its cap, so nothing may be called an orphan. */
  textSweepComplete: boolean;
  error: string | null;
};

export type MediaQuery = {
  view?: string | null;
  folder?: string | null;
  search?: string | null;
  page?: number;
  /** From `parsePage`, so the Ledger's rows-per-page control actually works. */
  pageSize?: number;
};

/**
 * Private trees excluded in SQL so the page totals are honest.
 *
 * Matches the key by prefix and the URL by substring, because the two are
 * stored independently: the key is `tutor-applications/resumes/cv.pdf` and the
 * url is `/api/media/tutor-applications/resumes/cv.pdf`.
 */
const NOT_PRIVATE: Prisma.AssetWhereInput = {
  NOT: {
    OR: PRIVATE_UPLOAD_ROOTS.flatMap((root) => [
      { key: { startsWith: `${root}/` } },
      { url: { contains: `/${root}/` } },
    ]),
  },
};

const MISSING_ALT: Prisma.AssetWhereInput = {
  mimeType: { startsWith: "image/" },
  OR: [{ altText: null }, { altText: "" }],
};

/**
 * The same rule as `weightVerdict`, in SQL.
 *
 * Two definitions of one rule is how they drift, so the thresholds are
 * imported rather than retyped. The SVG exclusion is a NOT on the mime type;
 * the rest is a straight OR.
 */
const HEAVY: Prisma.AssetWhereInput = {
  mimeType: { startsWith: "image/", not: "image/svg+xml" },
  OR: [{ sizeBytes: { gt: HEAVY_BYTES } }, { width: { gt: HEAVY_WIDTH } }],
};

function whereFor(query: MediaQuery): Prisma.AssetWhereInput {
  const search = query.search?.trim();
  const folder = query.folder?.trim();

  const clauses: Prisma.AssetWhereInput[] = [NOT_PRIVATE];

  if (query.view === "alt-missing") clauses.push(MISSING_ALT);
  if (query.view === "orphans") clauses.push(NO_FOREIGN_KEYS);
  if (query.view === "heavy") clauses.push(HEAVY);

  if (search) {
    clauses.push({
      OR: [
        { filename: { contains: search, mode: "insensitive" as const } },
        { altText: { contains: search, mode: "insensitive" as const } },
        { key: { contains: search, mode: "insensitive" as const } },
      ],
    });
  }

  // A derived folder is not a column, so it is matched on the key prefix the
  // folder was derived FROM. `unfiled` means "no folder segment at all", which
  // no prefix can express, so it is filtered in TypeScript below instead.
  if (folder && folder !== UNFILED) {
    clauses.push({
      OR: [{ key: { startsWith: `${folder}/` } }, { key: { startsWith: `ibgram/${folder}/` } }],
    });
  }

  return { AND: clauses };
}

/**
 * Every body-text column that could hold an upload URL, read once.
 *
 * Filtered to rows that already mention an upload path, so this reads a
 * handful of rows on a normal site rather than the whole CMS. Returns null
 * when the cap was hit — the caller must then not claim anything is unused.
 */
async function textHaystack(): Promise<string | null> {
  // The OR belongs on the row, not inside the string filter: `contains` is a
  // StringFilter and has no OR of its own.
  const mentionsAnUpload = [
    { body: { contains: "/api/media/" } },
    { body: { contains: "/uploads/" } },
    { body: { contains: "res.cloudinary.com" } },
  ];

  const [blocks, posts, sections] = await Promise.all([
    prisma.pageBlock.findMany({
      where: { OR: mentionsAnUpload },
      select: { body: true },
      take: TEXT_SWEEP_CAP + 1,
    }),
    prisma.blogPost.findMany({
      where: { OR: mentionsAnUpload },
      select: { body: true },
      take: TEXT_SWEEP_CAP + 1,
    }),
    prisma.homepageSection.findMany({
      where: { OR: mentionsAnUpload },
      select: { body: true },
      take: TEXT_SWEEP_CAP + 1,
    }),
  ]);

  const rows = [...blocks, ...posts, ...sections];
  if (
    blocks.length > TEXT_SWEEP_CAP ||
    posts.length > TEXT_SWEEP_CAP ||
    sections.length > TEXT_SWEEP_CAP
  ) {
    return null;
  }

  return rows.map((row) => row.body ?? "").join("\n");
}

export async function loadMediaLibrary(query: MediaQuery): Promise<MediaLibrary> {
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  // Clamped at 200, matching the Ledger's largest size. An unclamped `per`
  // from the URL is a `take` somebody can set to a million.
  const pageSize = Math.min(200, Math.max(1, Math.trunc(query.pageSize ?? MEDIA_PAGE_SIZE)));
  const view: MediaView =
    query.view === "alt-missing" || query.view === "orphans" || query.view === "heavy"
      ? query.view
      : "all";
  const folder = query.folder?.trim() || null;

  const empty: MediaLibrary = {
    rows: [],
    total: 0,
    page,
    pageSize,
    privateHidden: 0,
    folders: [],
    counts: { all: 0, altMissing: 0, orphans: 0, heavy: 0 },
    textSweepComplete: true,
    error: null,
  };

  try {
    const where = whereFor({ ...query, view, folder });

    const [raw, total, allCount, altMissingCount, orphanCount, heavyCount, keyRows, haystack] =
      await Promise.all([
        prisma.asset.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: pageSize,
          // Clamped so `?page=99999999999` cannot overflow Prisma's i32 skip.
          skip: Math.min(1_000_000, (page - 1) * pageSize),
          include: { _count: { select: USAGE_SELECT } },
        }),
        prisma.asset.count({ where }),
        prisma.asset.count({ where: NOT_PRIVATE }),
        prisma.asset.count({ where: { AND: [NOT_PRIVATE, MISSING_ALT] } }),
        prisma.asset.count({ where: { AND: [NOT_PRIVATE, NO_FOREIGN_KEYS] } }),
        prisma.asset.count({ where: { AND: [NOT_PRIVATE, HEAVY] } }),
        // Folder counts need every key, but only the key: one short column
        // across the whole table is cheaper than a group-by on an expression
        // Prisma cannot express anyway.
        prisma.asset.findMany({ where: NOT_PRIVATE, select: { key: true, url: true } }),
        textHaystack(),
      ]);

    const listable = raw.filter((asset) => isListableAsset(asset));
    const privateHidden = raw.length - listable.length;

    const rows: MediaRow[] = listable
      .map((asset) => {
        const usage: Record<string, number> = {};
        for (const key of USAGE_KEYS) {
          const count = asset._count[key] ?? 0;
          if (count > 0) usage[USAGE_RELATIONS[key]] = count;
        }
        return {
          id: asset.id,
          filename: asset.filename,
          key: asset.key,
          url: asset.url,
          provider: asset.provider,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          width: asset.width,
          height: asset.height,
          altText: asset.altText,
          folder: folderOfKey(asset.key),
          createdAt: asset.createdAt,
          alt: altVerdict(asset),
          weight: weightVerdict(asset),
          usage,
          usageCount: usageTotal(usage),
          referencedInText: haystack !== null && asset.key.length > 0 && haystack.includes(asset.key),
        };
      })
      // `unfiled` has no key prefix to match in SQL, so it is applied here.
      .filter((row) => (folder === UNFILED ? row.folder === UNFILED : true));

    const folderCounts = new Map<string, number>();
    for (const row of keyRows) {
      if (!isListableAsset(row)) continue;
      const name = folderOfKey(row.key);
      folderCounts.set(name, (folderCounts.get(name) ?? 0) + 1);
    }

    return {
      rows,
      total,
      page,
      pageSize,
      privateHidden,
      folders: [...folderCounts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      counts: { all: allCount, altMissing: altMissingCount, orphans: orphanCount, heavy: heavyCount },
      textSweepComplete: haystack !== null,
      error: null,
    };
  } catch (error) {
    return {
      ...empty,
      error: isUnmigratedSchemaError(error)
        ? "The media tables are not on this environment yet — the migration has not run."
        : error instanceof Error
          ? error.message
          : "Could not read the media library.",
    };
  }
}

/**
 * One asset, for the delete confirmation — re-read server-side rather than
 * trusted from the form, and refused outright when it is a private upload.
 */
export async function loadDeletableAsset(id: string): Promise<MediaRow | null> {
  const asset = await prisma.asset.findUnique({
    where: { id },
    include: { _count: { select: USAGE_SELECT } },
  });
  if (!asset || !isListableAsset(asset)) return null;

  const usage: Record<string, number> = {};
  for (const key of USAGE_KEYS) {
    const count = asset._count[key] ?? 0;
    if (count > 0) usage[USAGE_RELATIONS[key]] = count;
  }
  const haystack = await textHaystack();

  return {
    id: asset.id,
    filename: asset.filename,
    key: asset.key,
    url: asset.url,
    provider: asset.provider,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    altText: asset.altText,
    folder: folderOfKey(asset.key),
    createdAt: asset.createdAt,
    alt: altVerdict(asset),
    weight: weightVerdict(asset),
    usage,
    usageCount: usageTotal(usage),
    referencedInText: haystack !== null && asset.key.length > 0 && haystack.includes(asset.key),
  };
}

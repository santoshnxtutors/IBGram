/**
 * Which source file and content set own a URL — `scripts/gsc/map-all-targets.mjs`
 * as a server-side function.
 *
 * The script walked every JSON file under `src/lib` and indexed each record's
 * `canonicalUrl`. That is still the core, with two changes:
 *
 * - **Lazy and cached.** `src/lib` holds ~400 MB of SEO corpora. Nothing here
 *   imports a corpus (an `import x from "*.json"` would put it in a bundle);
 *   files are read with `fs` on the first lookup, a 4 KB head decides whether
 *   a file is worth parsing at all, and the resulting path index — a few
 *   thousand small entries — is kept for the life of the process.
 * - **More stores.** Records keyed by `path` (the Mumbai, UAE and Saudi
 *   indexes), the Gurgaon expansion's slug-keyed JSON, and the one-file-per-
 *   page TypeScript stores, which are found by file name rather than read.
 *
 * Server-only by use (it reads the disk); imported only from `gsc-admin.ts`.
 * Kept free of `server-only` so it can be checked from a plain script.
 */
import { existsSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type PageOwner = {
  /** The family of pages, e.g. "Mumbai pages". Always set. */
  contentSet: string;
  /** Repo-relative file holding the page's content, when it could be pinned down. */
  file: string | null;
  pageId: string | null;
  title: string | null;
  primaryKeyword: string | null;
  /** The admin editor for this page, when one exists. */
  editorHref: string | null;
};

type Entry = { file: string; pageId: string | null; title: string | null; primaryKeyword: string | null };
export type OwnerIndex = Map<string, Entry>;

/** Folder under `src/lib` → the name an operator knows the set by. */
const STORE_NAMES: Record<string, string> = {
  "generated-pages": "Generated SEO pages",
  "gurgaon-keywords": "Gurgaon keyword pages",
  "india-keywords": "India keyword pages",
  "mumbai-seo": "Mumbai pages",
  "uae-seo": "UAE pages",
  "saudi-seo": "Saudi Arabia pages",
  "gurgaon-seo": "Gurgaon local pages",
  "country-seo": "Country pages",
  "india-cities": "India city pages",
  "tutor-jobs-seo": "Tutor jobs pages",
  "igcse-subjects": "IGCSE subject pages",
};

/** JSON corpora whose records carry only a slug, and the URL prefix the slug lives under. */
const SLUG_STORES: Array<{ dir: string; prefix: string }> = [
  // The 500-page expansion is served under the hub (src/lib/gurgaon-seo/index.ts, `hubMeta`).
  { dir: "src/lib/gurgaon-seo/content/expansion", prefix: "/gurgaon/" },
];

/** One-file-per-page TypeScript stores, found by name, never read. */
const FILE_STORES: Array<{ match: RegExp; file: (slug: string) => string }> = [
  { match: /^\/igcse\/subject\/([a-z0-9-]+)\/$/, file: (s) => `src/lib/igcse-subjects/subjects/${s}.ts` },
  { match: /^\/([a-z0-9-]+)\/$/, file: (s) => `src/lib/gurgaon-seo/content/${s}.ts` },
  { match: /^\/([a-z0-9-]+)\/$/, file: (s) => `src/lib/tutor-jobs-seo/pages/${s}.ts` },
  { match: /^\/([a-z0-9-]+)\/$/, file: (s) => `src/lib/country-seo/countries/${s}.ts` },
  { match: /^\/([a-z0-9-]+)\/$/, file: (s) => `src/lib/india-cities/cities/${s}.ts` },
];

/** When no file could be pinned down, the URL's family by prefix — problem-pages.mjs's sections. */
const SECTIONS: Array<[string, RegExp]> = [
  ["Home page", /^\/$/],
  ["Mumbai pages", /^\/mumbai\//],
  ["UAE pages", /^\/uae\//],
  ["Saudi Arabia pages", /^\/saudi-arabia\//],
  ["Gurgaon hub pages", /^\/gurgaon\//],
  ["India keyword pages", /^\/india\//],
  ["Blog (database)", /^\/blog\//],
  ["IB tutor directory", /^\/ib-tutors\//],
  ["IGCSE tutor directory", /^\/igcse-tutors\//],
  ["IGCSE subject pages", /^\/igcse\//],
  ["Courses", /^\/courses\//],
  ["Programmes", /^\/programmes\//],
  ["Tutor profiles", /^\/tutors?\//],
  ["Gurgaon local pages", /-gurgaon\/$/],
];

export function sectionOf(urlPath: string): string {
  return SECTIONS.find(([, test]) => test.test(urlPath))?.[0] ?? "Other pages";
}

function storeOf(file: string): string {
  const folder = file.split("/")[2] ?? file;
  return STORE_NAMES[folder] ?? folder;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function recordPath(record: Record<string, unknown>, slugPrefix: string | null): string | null {
  if (typeof record.canonicalUrl === "string") {
    try {
      return new URL(record.canonicalUrl).pathname;
    } catch {
      return null;
    }
  }
  if (typeof record.path === "string" && record.path.startsWith("/")) return record.path;
  if (slugPrefix !== null && typeof record.slug === "string" && record.slug) return `${slugPrefix}${record.slug}/`;
  return null;
}

/**
 * Add one parsed JSON file's records to the index. Arrays, `{ pages: [...] }`
 * and slug-keyed objects are all handled, as the script did. A later file wins
 * a path, also as the script did.
 */
export function indexRecords(file: string, json: unknown, into: OwnerIndex, slugPrefix: string | null = null): void {
  const records: unknown[] = Array.isArray(json)
    ? json
    : json && typeof json === "object"
      ? Array.isArray((json as { pages?: unknown }).pages)
        ? (json as { pages: unknown[] }).pages
        : Object.values(json)
      : [];
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const r = record as Record<string, unknown>;
    const urlPath = recordPath(r, slugPrefix);
    if (!urlPath) continue;
    into.set(urlPath, {
      file,
      pageId: text(r.pageId),
      title: text(r.metaTitle) ?? text(r.title),
      primaryKeyword: text(r.primaryKeyword),
    });
  }
}

/** A page-record file announces itself in its first few hundred bytes; the rest are never parsed. */
const PAGE_RECORD_HEAD = /"(canonicalUrl|path)"\s*:\s*"(https?:\/\/|\/)/;

async function head(file: string, bytes = 4096): Promise<string> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Walk `<root>/src/lib` for page-record JSON. Exported for tests, which point
 * it at a fixture tree. Async so the reads yield to requests the server is
 * handling meanwhile; only the parses themselves block.
 */
export async function buildOwnerIndex(root: string): Promise<OwnerIndex> {
  const index: OwnerIndex = new Map();
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "__tests__") await walk(full);
        continue;
      }
      if (!entry.name.endsWith(".json")) continue;
      const relative = path.relative(root, full).split(path.sep).join("/");
      const slugStore = SLUG_STORES.find((store) => relative.startsWith(`${store.dir}/`));
      try {
        if (!slugStore && !PAGE_RECORD_HEAD.test(await head(full))) continue;
        indexRecords(relative, JSON.parse(await readFile(full, "utf8")), index, slugStore?.prefix ?? null);
      } catch {
        // One unreadable or malformed file must not lose the rest — the script's `catch {}`.
      }
    }
  };
  await walk(path.join(root, "src", "lib"));
  return index;
}

/** Who owns `urlPath`, from a built index plus the file-per-page stores under `root`. */
export function ownerOf(urlPath: string, index: OwnerIndex, root: string): PageOwner {
  const entry = index.get(urlPath);
  if (entry) {
    return {
      contentSet: storeOf(entry.file),
      file: entry.file,
      pageId: entry.pageId,
      title: entry.title,
      primaryKeyword: entry.primaryKeyword,
      // The JSON-store generated pages are the ones /admin/pages lists by pageId.
      editorHref:
        entry.pageId && entry.file.startsWith("src/lib/generated-pages/")
          ? `/admin/pages/${encodeURIComponent(entry.pageId)}/edit`
          : null,
    };
  }
  for (const store of FILE_STORES) {
    const slug = store.match.exec(urlPath)?.[1];
    if (!slug) continue;
    const file = store.file(slug);
    if (existsSync(path.join(root, file))) {
      return { contentSet: storeOf(file), file, pageId: null, title: null, primaryKeyword: null, editorHref: null };
    }
  }
  return { contentSet: sectionOf(urlPath), file: null, pageId: null, title: null, primaryKeyword: null, editorHref: null };
}

/**
 * ponytail: built once per process and never refreshed. The corpora change
 * only with a deploy, which restarts the process; add an mtime check if they
 * ever start changing under a running server. The promise is cached, so two
 * boards opening at once share one walk.
 */
let cached: Promise<OwnerIndex> | null = null;

export function ownerIndex(root: string = process.cwd()): Promise<OwnerIndex> {
  cached ??= buildOwnerIndex(root).catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
}

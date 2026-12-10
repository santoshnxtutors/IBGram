import "server-only";

import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";

import { uploadKeyOf } from "@/lib/uploads-privacy";

/**
 * Where an uploaded file's address can hide outside the database: the JSON
 * shards the generated landing pages render from (~380 MB under src/lib), and
 * the hand-written pages and components beside them. All of `src` ships to the
 * server (deploy.yml packs it because next.config.ts reads from it), so this
 * reads the same files the live site renders.
 *
 * One streamed pass collects every upload address in those files, then the
 * answer is cached, so asking about a row is a lookup rather than another
 * 400 MB read. Read with fs at run time — nothing here is `import`ed, so none
 * of the corpus can end up in a bundle.
 *
 * When the pass cannot run, or finds no files at all (a server shipped without
 * `src`), the answer is "unavailable", never "nothing references it".
 */

const SOURCE_FILE = /\.(json|tsx?)$/;

/**
 * An upload address: everything after an upload marker up to a quote, space,
 * bracket or backslash.
 *
 * ponytail: markers only. A bare key with no /api/media/, /uploads/ or
 * Cloudinary host in front of it is not found; matching bare keys would mean a
 * regex attempt at every character of 400 MB.
 */
const UPLOAD_ADDRESS = /(?:\/api\/media\/|\/uploads\/|res\.cloudinary\.com\/)[^\s"'`<>()\\]+/g;

/** Carried between chunks so an address split across a chunk boundary is still read whole. */
const OVERLAP = 1024;

export type UploadAddressIndex = { files: number; addresses: string[] };

export async function scanForUploadAddresses(root: string, chunkSize = 1 << 20): Promise<UploadAddressIndex> {
  const found = new Set<string>();
  let files = 0;

  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(full);
        continue;
      }
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name)) continue;
      files += 1;
      let carry = "";
      for await (const chunk of createReadStream(full, { encoding: "utf8", highWaterMark: chunkSize })) {
        // JSON may escape "/" as "\/"; an address written that way is still an address.
        const window = (carry + (chunk as string)).replace(/\\\//g, "/");
        for (const match of window.matchAll(UPLOAD_ADDRESS)) found.add(match[0]);
        carry = window.slice(-OVERLAP);
      }
    }
  };

  await walk(root);
  return { files, addresses: [...found] };
}

/**
 * Does any collected address mention this asset?
 *
 * By full key, and by file name alone, because a page can point at the same
 * file through another folder prefix. Over-matching only ever makes a file
 * look used, which is the safe direction.
 */
export function addressesMention(addresses: readonly string[], key: string): boolean {
  const normal = uploadKeyOf(key) ?? key.trim();
  const name = normal.split("/").pop() ?? "";
  if (!normal) return false;
  return addresses.some((address) => address.includes(normal) || (name.length > 0 && address.includes(name)));
}

export type JsonUsage =
  | { status: "ready"; files: number; addresses: string[] }
  | { status: "unavailable"; reason: string };

/** ponytail: a TTL. The corpus only changes on deploy, which restarts the process anyway. */
const TTL_MS = 15 * 60 * 1000;

type Entry = {
  at: number;
  /** This pass's answer, once it lands. */
  done: JsonUsage | null;
  /** The pass before, answered from while this one runs. */
  previous: JsonUsage | null;
  promise: Promise<JsonUsage>;
};

// On globalThis so a dev-server module reload does not start a second 400 MB pass.
const store = globalThis as typeof globalThis & { __ibgramMediaJsonUsage?: Entry };

function corpusRoot(): string {
  return path.join(/* turbopackIgnore: true */ process.cwd(), "src");
}

function current(): Entry {
  const existing = store.__ibgramMediaJsonUsage;
  if (existing && (Date.now() - existing.at < TTL_MS || existing.done === null)) return existing;

  const entry: Entry = {
    at: Date.now(),
    done: null,
    previous: existing?.done ?? null,
    promise: scanForUploadAddresses(corpusRoot())
      .then(
        (index): JsonUsage =>
          index.files === 0
            ? { status: "unavailable", reason: "No page files were found on this server to search." }
            : { status: "ready", ...index },
      )
      .catch(
        (error: unknown): JsonUsage => ({
          status: "unavailable",
          reason: `The page files could not be searched: ${error instanceof Error ? error.message : String(error)}`,
        }),
      )
      .then((result) => {
        entry.done = result;
        return result;
      }),
  };
  store.__ibgramMediaJsonUsage = entry;
  return entry;
}

/** For a page render: never waits. Null while the first pass is still running. */
export function peekJsonUsage(): JsonUsage | null {
  const entry = current();
  return entry.done ?? entry.previous;
}

/** For a write: waits for the current pass, never answers from a stale one. */
export function loadJsonUsage(): Promise<JsonUsage> {
  return current().promise;
}

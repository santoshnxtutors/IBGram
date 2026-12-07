/**
 * Move application materials out of `public/` (G11).
 *
 * ## What is wrong
 *
 * `UPLOAD_DIR` is `public/uploads`, so every uploaded file is a static asset
 * Next serves with no authentication. Application materials — CVs and identity
 * documents — sit in `tutor-applications/` and `job-applications/` under that
 * directory. Measured on the live database: 30 `JobApplication` rows, 29 with
 * a `resumeUrl`, all 29 pointing into that tree.
 *
 * The middleware and the `/api/media` gate close the two Next-served doors.
 * This closes the real one: while the bytes are inside `public/`, anything
 * that serves that directory without going through Next — a misconfigured
 * nginx `location`, a static export, somebody rsyncing the folder — hands them
 * over. A lock on the door does not help if the key is under the mat.
 *
 * ## What this does
 *
 *   1. Moves every file under a private root from `<UPLOAD_DIR>/<root>` to
 *      `<UPLOAD_PRIVATE_DIR>/<root>`, outside the web root.
 *   2. Rewrites stored `/uploads/...` URLs to `/api/media/...` so existing
 *      admin links keep working through the authenticated handler.
 *
 * ## Run it like this
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/uploads/make-private.ts
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/uploads/make-private.ts --write
 *
 * Without `--write` it prints what it would do and touches nothing. **Run the
 * rehearsal first and read it.** `DATABASE_URL` is production.
 *
 * ## Order matters, and getting it wrong costs you the files
 *
 * Set `UPLOAD_PRIVATE_DIR` in the environment, deploy the code, THEN run this.
 * Running it before the deploy leaves the app reading a directory the code
 * does not know about, and every document 404s until the deploy lands.
 *
 * The move is a copy-then-verify-then-delete, so an interrupted run leaves the
 * original in place rather than a half-written file in a directory nobody is
 * serving yet.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";

import { PRIVATE_UPLOAD_ROOTS, uploadKeyOf } from "../../src/lib/uploads-privacy";

const WRITE = process.argv.includes("--write");
const prisma = new PrismaClient();

function publicDir(): string {
  const env = process.env.UPLOAD_DIR?.trim();
  return env ? path.resolve(env) : path.join(process.cwd(), "public", "uploads");
}

function privateDir(): string {
  const env = process.env.UPLOAD_PRIVATE_DIR?.trim();
  // A sibling of the web root, never inside it. The default is deliberately
  // outside `public/` so a missing env var cannot silently re-expose anything.
  return env ? path.resolve(env) : path.join(process.cwd(), "private-uploads");
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256").update(await fs.readFile(file)).digest("hex");
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

async function main() {
  const from = publicDir();
  const to = privateDir();

  console.log(`\n=== MAKE UPLOADS PRIVATE ${WRITE ? "(WRITING)" : "(rehearsal)"} ===\n`);
  console.log(`  public dir   ${from}`);
  console.log(`  private dir  ${to}`);
  console.log(`  private roots ${PRIVATE_UPLOAD_ROOTS.join(", ")}\n`);

  /* ---- 1. the files ---------------------------------------------------- */
  let moved = 0;
  let skipped = 0;

  for (const root of PRIVATE_UPLOAD_ROOTS) {
    const files = await walk(path.join(from, root));
    console.log(`${root}: ${files.length} file(s)`);

    for (const source of files) {
      const relative = path.relative(from, source);
      const target = path.join(to, relative);

      if (!WRITE) {
        console.log(`  would move  ${relative}`);
        moved += 1;
        continue;
      }

      await fs.mkdir(path.dirname(target), { recursive: true });

      /**
       * Copy, verify by hash, then delete. Not `rename`: the private directory
       * may be on a different filesystem, where rename fails — and a failed
       * rename that was treated as success would delete the only copy.
       */
      await fs.copyFile(source, target);
      const [a, b] = await Promise.all([sha256(source), sha256(target)]);
      if (a !== b) {
        console.error(`  MISMATCH, left in place: ${relative}`);
        skipped += 1;
        continue;
      }
      await fs.unlink(source);
      console.log(`  moved  ${relative}`);
      moved += 1;
    }
  }

  /* ---- 2. the stored URLs ---------------------------------------------- */
  /**
   * Only `/uploads/...` values are rewritten. A row already pointing at
   * `/api/media/...` is correct and is left alone, so this is safe to run
   * twice — which matters, because the first run may be interrupted.
   */
  const applications = await prisma.jobApplication.findMany({
    where: { resumeUrl: { startsWith: "/uploads/" } },
    select: { id: true, resumeUrl: true },
  });

  console.log(`\nstored URLs to rewrite: ${applications.length}`);

  let rewritten = 0;
  for (const row of applications) {
    const key = uploadKeyOf(row.resumeUrl);
    if (!key) {
      console.error(`  unreadable, left alone: ${row.id}`);
      continue;
    }
    const next = `/api/media/${key}`;
    if (!WRITE) {
      console.log(`  would rewrite ${row.id} -> ${next.replace(/[^/]+$/, "<file>")}`);
      rewritten += 1;
      continue;
    }
    await prisma.jobApplication.update({ where: { id: row.id }, data: { resumeUrl: next } });
    rewritten += 1;
  }

  console.log(`\n=== ${WRITE ? "DONE" : "REHEARSAL"} ===`);
  console.log(`  files ${WRITE ? "moved" : "to move"}:     ${moved}`);
  if (skipped > 0) console.log(`  files left in place:  ${skipped}  <-- investigate these`);
  console.log(`  URLs ${WRITE ? "rewritten" : "to rewrite"}: ${rewritten}`);

  if (!WRITE) console.log("\nNothing was changed. Re-run with --write once the output above looks right.\n");
  else {
    console.log("\nNow verify, from a machine that is NOT signed in:");
    console.log("  curl -sI https://www.ibgram.com/uploads/tutor-applications/resumes/<a real filename>");
    console.log("  expect 404. A 200 means the files are still being served from somewhere else.\n");
  }

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  await prisma.$disconnect();
  process.exitCode = 1;
});

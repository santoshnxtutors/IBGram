#!/usr/bin/env node
/**
 * Moves private uploads out of `public/` and repoints the rows at the
 * authenticated document route.
 *
 *   node scripts/documents/migrate-private-uploads.mjs            # dry run
 *   node scripts/documents/migrate-private-uploads.mjs --write    # act
 *
 * `public/uploads/job-applications/**` and `public/uploads/tutor-applications/**`
 * are served statically by Next with no session check, so every resume and
 * applicant photo there is world-readable to anyone with the URL. They move to
 * `storage/private/<same relative path>`, and the matching
 * JobApplication.resumeUrl / photoUrl values change from `/uploads/<key>` to
 * `/admin/api/documents/<key>`.
 *
 * Plain Node on purpose: src/app/admin/_lib/documents.ts starts with
 * `import "server-only"`, which throws outside a request, so nothing here
 * imports it. The private root and the key charset are therefore duplicated
 * below — change one, change the other.
 *
 * Run order, and why it is this way round:
 *   copy -> verify the bytes -> unlink the public original -> update the row.
 * If the run dies between the unlink and the update, the document is private
 * but its admin link 404s, and re-running fixes the row. The other order would
 * leave the file publicly readable with the row already repointed, which is
 * the exact exposure this script exists to close.
 *
 * Re-running is safe. Phase 2 rewrites any row whose target key is present in
 * storage/private, whether this run put it there or an earlier one did.
 *
 * This writes to the database without going through the admin's `mutate()`
 * helper, which needs a signed-in staff context a CLI has no way to supply.
 * One AuditLog row is written inside the same transaction as the updates
 * instead, so the change is not invisible.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";

import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

dotenv.config({ quiet: true });

const WRITE = process.argv.slice(2).includes("--write");

const REPO_ROOT = process.cwd();
const PUBLIC_UPLOADS = path.join(REPO_ROOT, "public", "uploads");
// Keep in step with PRIVATE_ROOT in src/app/admin/_lib/documents.ts.
const PRIVATE_ROOT = path.join(REPO_ROOT, "storage", "private");

/** The two trees that hold private documents. The rest of public/uploads is site media. */
const PRIVATE_PREFIXES = ["job-applications", "tutor-applications"];

/** Keep in step with SEGMENT in src/app/admin/_lib/documents.ts. */
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * A key the document route will actually accept. A filename with a space or an
 * accent in it cannot be served, so it is reported rather than moved — moving
 * it would hide a file that nothing can then open.
 */
function keyIsServable(key) {
  const segments = key.split("/");
  if (segments.length < 2) return false;
  return segments.every((s) => s !== "" && s !== "." && s !== ".." && SEGMENT.test(s));
}

async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    // Regular files only: a symlink under public/ is not ours to relocate.
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

const plan = { moved: [], skipped: [], alreadyPrivate: [] };
const rowPlan = { repointed: [], missingFile: [], alreadyDone: null };

// ── Phase 1: relocate the files ──────────────────────────────────────────────
for (const prefix of PRIVATE_PREFIXES) {
  const files = await walk(path.join(PUBLIC_UPLOADS, prefix));
  for (const absolute of files) {
    const key = path.relative(PUBLIC_UPLOADS, absolute).split(path.sep).join("/");
    const target = path.join(PRIVATE_ROOT, ...key.split("/"));

    if (!keyIsServable(key)) {
      plan.skipped.push({ key, why: "filename has characters the document route rejects" });
      continue;
    }

    if (existsSync(target)) {
      // A previous run copied it but did not get to the unlink. Only drop the
      // public copy once the private one is proven identical.
      const [here, there] = await Promise.all([readFile(absolute), readFile(target)]);
      if (sha256(here) !== sha256(there)) {
        plan.skipped.push({ key, why: "a DIFFERENT file already exists at the private path" });
        continue;
      }
      plan.moved.push({ key, bytes: here.byteLength, note: "private copy already present" });
      if (WRITE) await unlink(absolute);
      continue;
    }

    const bytes = (await lstat(absolute)).size;
    plan.moved.push({ key, bytes });
    if (!WRITE) continue;

    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(absolute, target);
    // Verify before deleting anything. A short copy that is then unlinked is
    // unrecoverable, and these are the only copies of a candidate's documents.
    const [source, copied] = await Promise.all([readFile(absolute), readFile(target)]);
    if (source.byteLength !== copied.byteLength || sha256(source) !== sha256(copied)) {
      throw new Error(`Copy of ${key} does not match the original. Original left in place.`);
    }
    await unlink(absolute);
  }
}

// Anything already relocated by an earlier run, so phase 2 can repoint its row.
for (const prefix of PRIVATE_PREFIXES) {
  for (const absolute of await walk(path.join(PRIVATE_ROOT, prefix))) {
    plan.alreadyPrivate.push(path.relative(PRIVATE_ROOT, absolute).split(path.sep).join("/"));
  }
}

// ── Phase 2: repoint the rows ────────────────────────────────────────────────
/**
 * Every key that is private once this run finishes.
 *
 * Not `existsSync(storage/private/<key>)`: on a dry run nothing has been
 * copied yet, so that check reported every single row as "no file at the
 * private path" — including the rows the run was about to fix. The dry run has
 * to say what --write would actually do, so the set is the union of what phase
 * 1 moved (or would move) and what an earlier run already moved.
 */
const privateKeys = new Set([...plan.moved.map((file) => file.key), ...plan.alreadyPrivate]);

const prisma = new PrismaClient();
const updates = [];
/**
 * Held rather than thrown, so the report below still prints.
 *
 * Phase 1 has already moved files by this point. A database blip that took the
 * process down with a bare stack trace left the operator with no record of
 * which files had just moved, which is the one thing they need in order to
 * know the run is safe to repeat.
 */
let phase2Error = null;

try {
  const publicPrefixes = PRIVATE_PREFIXES.map((p) => `/uploads/${p}/`);
  const rows = await prisma.jobApplication.findMany({
    where: {
      OR: publicPrefixes.flatMap((prefix) => [
        { resumeUrl: { startsWith: prefix } },
        { photoUrl: { startsWith: prefix } },
      ]),
    },
    select: { id: true, resumeUrl: true, photoUrl: true },
  });

  for (const row of rows) {
    const data = {};
    for (const field of ["resumeUrl", "photoUrl"]) {
      const url = row[field];
      if (!url || !publicPrefixes.some((prefix) => url.startsWith(prefix))) continue;

      const key = url.slice("/uploads/".length);
      if (!keyIsServable(key)) {
        rowPlan.missingFile.push({ id: row.id, field, url, why: "key is not servable" });
        continue;
      }
      if (!privateKeys.has(key)) {
        // The file is in neither public/uploads nor storage/private — almost
        // always a row whose upload lives on another machine (the production
        // server) while this run sees only the local tree. Left alone rather
        // than repointed at a route that would 404, so the broken link stays
        // visible instead of being papered over.
        rowPlan.missingFile.push({ id: row.id, field, url, why: "no file in either tree" });
        continue;
      }
      data[field] = `/admin/api/documents/${key}`;
      rowPlan.repointed.push({ id: row.id, field, from: url, to: data[field] });
    }
    if (Object.keys(data).length > 0) updates.push({ id: row.id, data });
  }

  rowPlan.alreadyDone = await prisma.jobApplication.count({
    where: {
      OR: [
        { resumeUrl: { startsWith: "/admin/api/documents/" } },
        { photoUrl: { startsWith: "/admin/api/documents/" } },
      ],
    },
  });

  if (WRITE && updates.length > 0) {
    await prisma.$transaction(
      async (tx) => {
        for (const update of updates) {
          await tx.jobApplication.update({ where: { id: update.id }, data: update.data });
        }
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "document.migratePrivateUploads",
            entityType: "JobApplication",
            metadata: {
              reason: "Move private uploads out of public/ and behind the authenticated route.",
              script: "scripts/documents/migrate-private-uploads.mjs",
              filesMoved: plan.moved.length,
              rowsRepointed: rowPlan.repointed.length,
            },
            afterJson: rowPlan.repointed,
          },
        });
      },
      { timeout: 60_000, maxWait: 20_000 },
    );
  }
} catch (error) {
  phase2Error = error;
} finally {
  await prisma.$disconnect();
}

// ── Report ───────────────────────────────────────────────────────────────────
const label = WRITE ? "APPLIED" : "DRY RUN (nothing changed — pass --write to act)";
console.log(`\nmigrate-private-uploads — ${label}\n`);

console.log(`Files to move out of public/  ${plan.moved.length}`);
for (const file of plan.moved) {
  console.log(`  ${file.key}  (${file.bytes} bytes)${file.note ? `  [${file.note}]` : ""}`);
}

if (plan.skipped.length > 0) {
  console.log(`\nSkipped  ${plan.skipped.length}`);
  for (const file of plan.skipped) console.log(`  ${file.key}  — ${file.why}`);
}

console.log(`\nAlready under storage/private  ${plan.alreadyPrivate.length}`);
console.log(`Rows to repoint  ${rowPlan.repointed.length}`);
for (const row of rowPlan.repointed) {
  console.log(`  ${row.id}.${row.field}  ${row.from}  ->  ${row.to}`);
}

if (rowPlan.missingFile.length > 0) {
  console.log(`\nRows left alone  ${rowPlan.missingFile.length}`);
  for (const row of rowPlan.missingFile) console.log(`  ${row.id}.${row.field}  ${row.url}  — ${row.why}`);
}

console.log(
  `\nRows already on the authenticated route  ${rowPlan.alreadyDone ?? "not counted (see the error below)"}`,
);

if (phase2Error) {
  console.error(
    "\nRepointing the rows FAILED. Any file listed above has already moved out of public/," +
      "\nso re-run this script once the database is reachable — it is idempotent.\n",
  );
  throw phase2Error;
}

console.log(
  WRITE
    ? "\nDone. Confirm storage/ is ignored by git before committing.\n"
    : "\nRe-run with --write to move the files and update the rows.\n",
);

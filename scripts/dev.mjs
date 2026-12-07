/**
 * Dev server launcher.
 *
 * This repo's src/ is ~413 MB, nearly all of it generated SEO data compiled to
 * TS/JSON modules (uae-seo 150 MB, mumbai-seo 78 MB, generated-pages 69 MB,
 * india-cities 54 MB). Two things made `next dev` unusable on a laptop:
 *
 *   1. webpack parses and holds every one of those modules — src/lib/
 *      generated-pages/registry.ts alone statically imports 18 JSON shards,
 *      one of them 25 MB, and the admin console imports it transitively.
 *   2. the file watcher tracked all ~1,900 files.
 *
 * Turbopack handles large modules far better, and next.config.ts now ignores
 * the generated-data directories in the watcher. An explicit heap ceiling keeps
 * Node collecting instead of letting the OS swap, which is what froze the
 * machine.
 *
 * Use `npm run dev:webpack` if a Turbopack-specific problem appears.
 */
import { spawn } from "node:child_process";
import os from "node:os";

const totalMb = Math.round(os.totalmem() / 1024 / 1024);
const freeMb = Math.round(os.freemem() / 1024 / 1024);

/**
 * Size the heap from FREE memory, not total.
 *
 * This is the bug that took the dev server down repeatedly: the cap was set
 * from total RAM (15.7 GB → 6 GB heap) on a machine with only ~3.6 GB actually
 * free. When webpack compiled a heavy route and grew toward that cap, Windows
 * could not satisfy the allocation and Node died instantly — with no "heap out
 * of memory" line, because V8's own limit was never reached. The silent death
 * mid-compile looked like a crash under load, and raising the cap made it
 * worse, not better.
 *
 * Leave 1.5 GB of headroom for the OS, then take 70% of what remains.
 *
 * The ceiling is 6144, not 4096. Next has its own memory guard — "Server is
 * approaching the used memory threshold, restarting..." — which fires relative
 * to this limit. At 4096 it tripped part-way through compiling the admin
 * routes and took 43 SECONDS to come back; every request in that window got
 * ERR_CONNECTION_REFUSED, which read as four failing pages in the e2e sweep
 * rather than as one restarting server. Raising the ceiling removes the
 * restart; the freemem rule above still stops it exceeding what is actually
 * available, which is the mistake this file was written to prevent.
 */
const usableMb = Math.max(0, freeMb - 1536);
const heapMb = Number(process.env.DEV_HEAP_MB) || Math.max(1536, Math.min(6144, Math.floor(usableMb * 0.7)));

console.log(`[dev] heap ${heapMb} MB — ${freeMb} MB free of ${totalMb} MB`);

if (freeMb < 3072) {
  console.warn(
    `[dev] WARNING: only ${freeMb} MB free. Close Chrome/VS Code windows, or the dev
` +
      `[dev] server may be killed mid-compile by the OS. Override with DEV_HEAP_MB.`,
  );
}

/**
 * Turbopack by default, webpack by explicit request.
 *
 * This was inverted — it read `DEV_BUNDLER === "turbopack" ? turbopack : webpack`,
 * so the default was webpack, against everything the comment at the top of this
 * file says. The consequence is exactly what that comment predicts: webpack
 * parses and holds all ~413 MB of generated SEO data, including the 25 MB JSON
 * shard that `src/lib/generated-pages/registry.ts` statically imports, on every
 * cold route. Boot went to 85 seconds and compiling `/` sat there with the
 * process idle — not working, waiting.
 *
 * The watcher excludes in `next.config.ts` live inside its `webpack:` hook, so
 * they never applied under Turbopack anyway; under webpack they were the only
 * thing keeping the file watcher survivable. Flipping the default makes the
 * documented setup the actual one.
 *
 * `DEV_BUNDLER=webpack npm run dev` — or `npm run dev:webpack` — is still the
 * escape hatch the comment promises, for a Turbopack-specific problem.
 */
const bundler = process.env.DEV_BUNDLER === "webpack" ? "--webpack" : "--turbopack";
console.log(`[dev] bundler ${bundler.replace("--", "")}`);

const child = spawn("npx", ["next", "dev", bundler, ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=${heapMb}`.trim(),
  },
});

child.on("exit", (code) => process.exit(code ?? 0));

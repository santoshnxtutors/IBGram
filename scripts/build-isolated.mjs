/**
 * Run `next build` into its own dist folder.
 *
 * `next build` empties the dist directory before it starts, so building while
 * `next dev` is serving from `.next` takes the dev server down mid-request —
 * which is exactly what happened on 8 Nov 2026 during the Phase 0 E2E run.
 * NEXT_DIST_DIR is read by next.config.ts.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { cpus, freemem, totalmem } from "node:os";
import path from "node:path";

const DIST = process.env.NEXT_DIST_DIR || ".next-build";

/**
 * Delete generated route types belonging to any OTHER dist directory.
 *
 * `tsconfig.json` includes the generated types of several dist dirs at once
 * (`.next/types`, `.next-build/types`, and whatever Next re-adds — it put
 * `.next-build/dev/types` back during the last run). Next generates one file
 * per route and NEVER prunes, so renaming or deleting a source file leaves a
 * `.ts` behind that imports a module which no longer exists.
 *
 * `next build` empties only the dist dir it writes. This script writes to
 * `.next-build`, so `.next/types` is never cleaned by it — and a leftover
 * there failed this build twice, 10 and 18 minutes in, with:
 *
 *   .next/types/app/admin/_ui/layout.ts:2:24
 *   Type error: Cannot find module '.../src/app/admin/_ui/layout.js'
 *
 * after `_ui/layout.tsx` was renamed to `_ui/page-shell.tsx`. The error names
 * a generated file nobody wrote, for a source file that is already gone, so it
 * reads as a mystery rather than as stale output.
 *
 * Only the `types` folders, never a whole dist dir: a running `next dev` keeps
 * serving from `.next` and regenerates these on its next compile. Building
 * while dev runs is already unsupported — the whole reason this script exists
 * is that `next build` would otherwise empty `.next` underneath it.
 */
for (const entry of readdirSync(".", { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith(".next")) continue;
  if (entry.name === DIST) continue;
  for (const sub of ["types", path.join("dev", "types")]) {
    const stale = path.join(entry.name, sub);
    if (!existsSync(stale)) continue;
    rmSync(stale, { recursive: true, force: true });
    console.log(`[build] pruned stale generated types: ${stale}`);
  }
}

/**
 * Size the build to the machine it is actually on.
 *
 * This used to ask for an 8 GB heap unconditionally and let Next spawn one
 * worker per core. On a 12-core laptop with 15.4 GB of RAM and ~6 GB free,
 * that is 8 GB for the main process plus eleven workers each loading an app
 * whose `src/` is 413 MB — so Windows swapped to the page file, the disk
 * thrashed, and the whole machine locked up. It was repeatedly reported as
 * the build "hanging"; it was never hanging, it simply did not fit.
 *
 * CI has the memory and keeps the fast settings. A smaller machine gets a
 * build that completes slowly instead of one that takes the desktop down,
 * which is the right trade every time — a developer cannot read an error
 * message on a frozen laptop.
 *
 * `BUILD_HEAP_MB` and `NEXT_BUILD_CPUS` still override, so CI pins whatever
 * it wants and this guesses nothing there.
 */
const freeMb = Math.floor(freemem() / 1024 / 1024);
const totalMb = Math.floor(totalmem() / 1024 / 1024);
const cores = cpus().length;

/**
 * Workers are the multiplier, so they are capped first.
 *
 * Each one is a process that loads the app to collect page data. Budgeting
 * ~1.2 GB each and holding 2 GB back for the OS and the main process is what
 * keeps the total inside physical memory. Always at least one: zero workers
 * is not a build.
 */
const autoCpus = Math.max(1, Math.min(4, cores - 1, Math.floor((freeMb - 2048) / 1200)));
const buildCpus = Number(process.env.NEXT_BUILD_CPUS) || autoCpus;

/**
 * The heap, sized from TOTAL memory, not free — and deliberately generous.
 *
 * A first attempt derived it from free memory and landed on 4096, which died
 * with `FATAL ERROR: Reached heap limit` during the COMPILE, at exit 134.
 * That was the wrong dial. The two phases have opposite shapes:
 *
 *   - **Compile** needs a large heap and spawns NO workers. One process.
 *   - **Page data / static generation** spawns one worker per core and needs
 *     comparatively little in the parent.
 *
 * So the freeze and the OOM had different causes: eleven concurrent workers
 * exhausted the machine, while a small heap starved a single-process compile.
 * Capping the workers fixes the first without causing the second; shrinking
 * the heap fixed neither and broke the compile.
 *
 * `--max-old-space-size` is a CEILING, not a reservation — V8 grows into it
 * only as needed, so a high value costs nothing when the build does not need
 * it. Based on total rather than free memory for the same reason: free memory
 * is whatever else happens to be running at launch, which has no bearing on
 * how much heap the compile requires.
 *
 * The floor is 8192 because this repo measurably needs it: 7865 died with
 * `Ineffective mark-compacts near heap limit` during compile on a machine
 * with 10.8 GB free, so it was the ceiling that was short, not the RAM. The
 * cause is `src/` — ~413 MB, nearly all generated SEO JSON that webpack has
 * to hold while bundling. Trimming that is the only thing that would make
 * this number smaller; until then the build needs the room and saying so
 * beats rediscovering it at exit 134.
 */
const autoHeap = Math.min(12288, Math.max(8192, Math.floor(totalMb * 0.65)));
const heapMb = Number(process.env.BUILD_HEAP_MB) || autoHeap;

console.log(
  `[build] machine: ${(totalMb / 1024).toFixed(1)} GB RAM, ${(freeMb / 1024).toFixed(1)} GB free, ${cores} cores`,
);
console.log(`[build] using: ${heapMb} MB heap, ${buildCpus} worker(s)`);
if (freeMb < 6144) {
  console.log(
    "[build] NOTE: under 6 GB free. Closing Chrome and other heavy apps will make this",
  );
  console.log("[build]       faster and safer. Override with BUILD_HEAP_MB / NEXT_BUILD_CPUS.");
}

const child = spawn("npx", ["next", "build", "--webpack"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: {
    ...process.env,
    NEXT_DIST_DIR: DIST,
    // Read by next.config.ts into `experimental.cpus`, which is what bounds
    // the page-data and static-generation worker pool.
    NEXT_BUILD_CPUS: String(buildCpus),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=${heapMb}`.trim(),
  },
});

child.on("exit", (code) => process.exit(code ?? 1));

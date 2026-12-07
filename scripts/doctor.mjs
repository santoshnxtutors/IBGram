/**
 * Pre-flight check before anything heavy (dev server, build, E2E sweep).
 *
 * Written after the Phase 0 dev server was killed six times. Every death looked
 * like a crash under load; the real cause was the OS failing an allocation
 * because the heap cap had been sized from TOTAL rather than FREE memory. This
 * makes that state visible before you start, instead of 20 minutes in.
 */
import os from "node:os";
import { execSync } from "node:child_process";

const MB = 1024 * 1024;
const totalMb = Math.round(os.totalmem() / MB);
const freeMb = Math.round(os.freemem() / MB);
const pct = Math.round((freeMb / totalMb) * 100);

function hogs() {
  if (process.platform !== "win32") return [];
  try {
    const raw = execSync(
      'powershell -NoProfile -Command "Get-Process | Sort-Object WorkingSet64 -Descending | ' +
        'Select-Object -First 6 ProcessName,@{n=\'MB\';e={[math]::Round($_.WorkingSet64/1MB)}} | ConvertTo-Json -Compress"',
      { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] },
    );
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

console.log(`\nMemory   ${freeMb} MB free of ${totalMb} MB  (${pct}%)`);

const top = hogs();
if (top.length) {
  console.log("\nLargest processes:");
  for (const p of top) console.log(`  ${String(p.MB).padStart(6)} MB  ${p.ProcessName}`);
}

const problems = [];
if (freeMb < 3072) {
  problems.push(
    `Only ${freeMb} MB free. The dev server needs room to compile; below ~3 GB it gets\n` +
      `  killed mid-compile by the OS with no error message. Close browser and editor windows.`,
  );
}

console.log("");
if (problems.length) {
  for (const p of problems) console.log(`FAIL  ${p}`);
  console.log(
    "\nRule of thumb learned the hard way: run ONE heavy thing at a time.\n" +
      "  A dev server + a Playwright sweep + vitest together will not fit on this machine.\n" +
      "  And never `npm run build` while a dev server runs — use `npm run build:isolated`.\n",
  );
  process.exit(1);
}

console.log("OK    enough headroom to run a dev server or a test sweep.\n");

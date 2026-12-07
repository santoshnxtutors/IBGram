/**
 * Run the automation engine once, right now, from this machine.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/automation/run-tick.ts
 *
 * The same `tick()` the HTTP endpoint calls — not a reimplementation of it,
 * which is the point: a local rehearsal that exercised different code would
 * prove nothing about the thing that actually runs.
 *
 * ## Why this exists
 *
 * Until it did, the only way to make a scheduled rule fire was to deploy, put
 * a secret on a server, and point a cron at a URL. So the first time anybody
 * saw the engine run was in production, against live families — which is
 * exactly backwards. Every rule is seeded in dry run, and this is how you
 * watch a day's worth of dry-run decisions before any of them reach a person.
 *
 * ## What it does to the database
 *
 * `DATABASE_URL` is the live database, so the `AutomationRun` rows this writes
 * are real rows and will appear in `/admin/logs/automation`. That is the
 * intention — it is the trace you are trying to read. What it does NOT do is
 * act on anybody, as long as the rules are in dry run: a dry run records what
 * it WOULD have done and sends nothing, changes nothing, assigns nobody.
 *
 * Check what is armed before running this on a hunch:
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/automation/status.ts
 *
 * A rule showing LIVE will really act. That is what arming it means.
 */
import { config } from "dotenv";

config();

async function main() {
  const { prisma } = await import("@/lib/db");

  /* ---- refuse to surprise anybody -------------------------------------- */
  const armed = await prisma.automationRule.findMany({
    where: { enabled: true, dryRun: false, autoDisabledAt: null },
    select: { name: true },
  });

  const force = process.argv.includes("--yes");

  console.log("\n=== AUTOMATION TICK ===\n");

  if (armed.length > 0 && !force) {
    console.log(`  ${armed.length} rule(s) are ARMED and will really act:\n`);
    for (const rule of armed) console.log("    - " + rule.name);
    console.log("");
    console.log("  These will email people, assign leads and change records for real.");
    console.log("  If that is what you want, re-run with --yes:");
    console.log("");
    console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/automation/run-tick.ts --yes");
    console.log("");
    await prisma.$disconnect();
    return;
  }

  if (armed.length === 0) {
    console.log("  Every rule is rehearsing. Nothing will be sent or changed.\n");
  } else {
    console.log(`  ${armed.length} rule(s) are ARMED — proceeding because --yes was given.\n`);
  }

  const { tick } = await import("@/lib/automation/tick");

  const startedAt = Date.now();
  const result = await tick();
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

  /* ---- what happened --------------------------------------------------- */
  console.log(JSON.stringify(result, null, 2));

  const rules = Array.isArray((result as { rules?: unknown }).rules)
    ? ((result as { rules: Array<Record<string, unknown>> }).rules ?? [])
    : [];

  if (rules.length > 0) {
    console.log("\n  " + "rule".padEnd(42) + "seen".padEnd(7) + "matched".padEnd(9) + "ran".padEnd(6) + "failed");
    console.log("  " + "-".repeat(70));
    for (const rule of rules) {
      console.log(
        "  " +
          String(rule.name ?? "").slice(0, 41).padEnd(42) +
          String(rule.considered ?? 0).padEnd(7) +
          String(rule.matched ?? 0).padEnd(9) +
          String(rule.ran ?? 0).padEnd(6) +
          String(rule.failed ?? 0),
      );
      for (const note of (rule.notes as string[] | undefined) ?? []) {
        console.log("      note: " + note);
      }
    }
  }

  const runs = await prisma.automationRun.count();
  console.log("\n  took                   " + elapsed + "s");
  console.log("  run rows in total      " + runs);
  console.log("");
  console.log("  Read the traces at /admin/logs/automation, or:");
  console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/automation/status.ts\n");

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

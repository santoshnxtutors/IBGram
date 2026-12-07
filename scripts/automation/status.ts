/**
 * Is the automation engine actually running?
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/automation/status.ts
 *
 * Read-only. Answers the one question the console cannot: whether anything is
 * calling `/api/automation/tick`. A rule can be enabled, correct and
 * completely inert, and from `/admin/rules` that looks identical to a rule
 * that is working — the difference is whether runs are being recorded, and
 * that is what this prints.
 *
 * Run it a few minutes after wiring up the scheduler. If "runs in the last
 * hour" is zero, the cron is not reaching the endpoint, and the rules are
 * decoration.
 */
import { config } from "dotenv";

config();

async function main() {
  const { prisma } = await import("@/lib/db");

  const now = new Date();
  const hourAgo = new Date(now.getTime() - 60 * 60_000);
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);

  const rules = await prisma.automationRule.findMany({
    select: {
      name: true,
      enabled: true,
      dryRun: true,
      runCount: true,
      lastRunAt: true,
      lastError: true,
      autoDisabledAt: true,
      autoDisabledReason: true,
      trigger: true,
    },
    orderBy: { name: "asc" },
  });

  console.log("\n=== AUTOMATION STATUS ===\n");

  if (rules.length === 0) {
    console.log("  No rules at all. Seed them:");
    console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/automation/seed-starter-rules.ts --write\n");
    await prisma.$disconnect();
    return;
  }

  console.log("  " + "rule".padEnd(40) + "state".padEnd(12) + "runs".padEnd(7) + "last run");
  console.log("  " + "-".repeat(40) + "-".repeat(12) + "-".repeat(7) + "-".repeat(17));

  for (const rule of rules) {
    const state = rule.autoDisabledAt
      ? "AUTO-OFF"
      : !rule.enabled
        ? "off"
        : rule.dryRun
          ? "rehearsing"
          : "LIVE";

    console.log(
      "  " +
        rule.name.slice(0, 39).padEnd(40) +
        state.padEnd(12) +
        String(rule.runCount).padEnd(7) +
        (rule.lastRunAt ? rule.lastRunAt.toISOString().slice(0, 16).replace("T", " ") : "never"),
    );

    if (rule.autoDisabledReason) console.log("      auto-disabled: " + rule.autoDisabledReason);
    if (rule.lastError) console.log("      last error:    " + rule.lastError.slice(0, 120));
  }

  /* ---- is the scheduler alive? ----------------------------------------- */
  const [runsLastHour, runsLastDay, totalRuns, newestRun] = await Promise.all([
    prisma.automationRun.count({ where: { startedAt: { gte: hourAgo } } }),
    prisma.automationRun.count({ where: { startedAt: { gte: dayAgo } } }),
    prisma.automationRun.count(),
    prisma.automationRun.findFirst({
      orderBy: { startedAt: "desc" },
      select: { startedAt: true, status: true },
    }),
  ]);

  console.log("\n  rules                  " + rules.length);
  console.log("  rehearsing             " + rules.filter((r) => r.dryRun && r.enabled).length);
  console.log("  LIVE                   " + rules.filter((r) => !r.dryRun && r.enabled).length);
  console.log("  auto-disabled          " + rules.filter((r) => r.autoDisabledAt).length);

  console.log("\n  runs recorded, total   " + totalRuns);
  console.log("  runs in the last day   " + runsLastDay);
  console.log("  runs in the last hour  " + runsLastHour);
  if (newestRun) {
    const mins = Math.floor((now.getTime() - newestRun.startedAt.getTime()) / 60_000);
    console.log("  most recent run        " + mins + " minute(s) ago (" + newestRun.status + ")");
  }

  console.log("\n=== VERDICT ===\n");

  if (totalRuns === 0) {
    console.log("  NOTHING HAS EVER RUN.");
    console.log("");
    console.log("  The rules exist and are correct, and not one of them has fired, because");
    console.log("  no scheduler is calling the tick. Until something does, they are");
    console.log("  decoration. On the server:");
    console.log("");
    console.log("    */5 * * * * curl -fsS -m 120 -X POST \\");
    console.log("      -H \"Authorization: Bearer $AUTOMATION_TICK_SECRET\" \\");
    console.log("      https://www.ibgram.com/api/automation/tick >/dev/null 2>&1");
    console.log("");
    console.log("  It is a POST. A GET returns 405 and the cron will look like it is");
    console.log("  working. A wrong secret returns 404, not 401, on purpose.");
  } else if (runsLastHour === 0) {
    console.log("  The engine HAS run before, but not in the last hour.");
    console.log("");
    console.log("  Either the scheduler has stopped, or every rule's interval is longer");
    console.log("  than an hour. Check the 'last run' column above against each rule's");
    console.log("  schedule before assuming the cron is broken.");
  } else {
    console.log("  Running. " + runsLastHour + " run(s) in the last hour.");
    const live = rules.filter((r) => !r.dryRun && r.enabled).length;
    if (live === 0) {
      console.log("");
      console.log("  Every rule is still REHEARSING, which is the safe default they were");
      console.log("  seeded in. They are recording what they would do and changing");
      console.log("  nothing. Read /admin/logs/automation, then arm them one at a time.");
    }
  }
  console.log("");

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

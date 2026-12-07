/**
 * Did the Phase 6 migration actually land, and land correctly?
 *
 * Read-only. "The table exists" is a weaker claim than it sounds: a partially
 * applied migration leaves the table there with columns missing, and every
 * query against it then fails at runtime rather than at deploy. So this checks
 * the columns, the indexes and the foreign keys individually, and finishes by
 * actually querying each model through Prisma — because a schema the client
 * cannot read is not a schema that works.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/phase6-verify-schema.ts
 */
import { config } from "dotenv";

config();

const EXPECTED: Record<string, string[]> = {
  AutomationRule: [
    "id", "name", "trigger", "conditions", "actions", "enabled", "dryRun",
    "hourlyCeiling", "autoDisabledAt", "autoDisabledReason", "runCount",
    "lastRunAt", "lastError", "createdById", "createdAt", "updatedAt",
  ],
  AutomationRun: [
    "id", "ruleId", "subjectType", "subjectId", "status", "steps", "error",
    "dryRun", "hop", "parentRunId", "startedAt", "finishedAt",
  ],
  CannedReply: [
    "id", "title", "body", "tags", "surface", "createdById", "usageCount",
    "lastUsedAt", "enabled", "createdAt", "updatedAt",
  ],
};

async function main() {
  const { prisma } = await import("@/lib/db");
  const problems: string[] = [];

  console.log("\n=== PHASE 6 SCHEMA VERIFICATION ===\n");

  /* ---- columns, per table ---------------------------------------------- */
  for (const [table, columns] of Object.entries(EXPECTED)) {
    // current_schema(), not 'public': this database's search_path is
    // ibgram_app, and a check hardcoding 'public' finds nothing and reports a
    // missing table that is in fact present.
    const rows = await prisma.$queryRawUnsafe<Array<{ column_name: string; is_nullable: string }>>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1`,
      table,
    );
    const present = new Set(rows.map((r) => r.column_name));
    const missing = columns.filter((c) => !present.has(c));
    const extra = [...present].filter((c) => !columns.includes(c));

    console.log(`${table}`);
    console.log(`  columns          ${present.size} present, ${missing.length} missing`);
    if (missing.length > 0) {
      console.log(`  MISSING          ${missing.join(", ")}`);
      problems.push(`${table} is missing: ${missing.join(", ")}`);
    }
    if (extra.length > 0) console.log(`  extra (harmless) ${extra.join(", ")}`);
  }

  /* ---- indexes and foreign keys ---------------------------------------- */
  const indexes = await prisma.$queryRawUnsafe<Array<{ tablename: string; indexname: string }>>(
    `SELECT tablename, indexname FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename IN ('AutomationRule','AutomationRun','CannedReply')
      ORDER BY tablename, indexname`,
  );
  console.log(`\nIndexes            ${indexes.length}`);
  for (const i of indexes) console.log(`  ${i.tablename}.${i.indexname}`);
  if (indexes.length < 9) problems.push(`expected at least 9 indexes, found ${indexes.length}`);

  const fks = await prisma.$queryRawUnsafe<Array<{ table_name: string; constraint_name: string }>>(
    `SELECT tc.table_name, tc.constraint_name
       FROM information_schema.table_constraints tc
      WHERE tc.table_schema = current_schema()
        AND tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_name IN ('AutomationRule','AutomationRun','CannedReply')`,
  );
  console.log(`\nForeign keys       ${fks.length}`);
  for (const f of fks) console.log(`  ${f.table_name}.${f.constraint_name}`);
  if (fks.length !== 3) problems.push(`expected 3 foreign keys, found ${fks.length}`);

  /* ---- the real test: can Prisma read them? ---------------------------- */
  console.log("\nPrisma can query:");
  for (const [label, run] of [
    ["automationRule", () => prisma.automationRule.count()],
    ["automationRun", () => prisma.automationRun.count()],
    ["cannedReply", () => prisma.cannedReply.count()],
  ] as const) {
    try {
      console.log(`  ${label.padEnd(18)} yes (${await run()} rows)`);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`  ${label.padEnd(18)} NO - ${message}`);
      problems.push(`${label} is not queryable: ${message}`);
    }
  }

  /* ---- Phases 1-5 untouched -------------------------------------------- */
  console.log("\nPhases 1-5 still intact:");
  for (const [label, run] of [
    ["macro", () => prisma.macro.count()],
    ["routingRule", () => prisma.routingRule.count()],
    ["slaPolicy", () => prisma.slaPolicy.count()],
    ["ledgerEntry", () => prisma.ledgerEntry.count()],
    ["payment", () => prisma.payment.count()],
    ["workItem", () => prisma.workItem.count()],
  ] as const) {
    try {
      console.log(`  ${label.padEnd(18)} ${await run()} rows`);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`  ${label.padEnd(18)} BROKEN - ${message}`);
      problems.push(`${label} broke: ${message}`);
    }
  }

  console.log("\n=== VERDICT ===\n");
  if (problems.length === 0) {
    console.log("  Phase 6 schema is correct and Phases 1-5 are unaffected.\n");
  } else {
    console.log(`  ${problems.length} problem(s):`);
    for (const p of problems) console.log(`    - ${p}`);
    console.log("");
    process.exitCode = 1;
  }

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

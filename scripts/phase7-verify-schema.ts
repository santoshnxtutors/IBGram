/**
 * Did the Phase 7 migration actually land, and land correctly?
 *
 * Read-only. "The table exists" is a weaker claim than it sounds: a partially
 * applied migration leaves the table there with columns missing, and every
 * query against it then fails at runtime rather than at deploy. So this checks
 * the columns, the indexes, the two relaxed NOT NULLs and the check
 * constraint individually, and finishes by actually querying each model
 * through Prisma — because a schema the client cannot read is not a schema
 * that works.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/phase7-verify-schema.ts
 */
import { config } from "dotenv";

config();

const EXPECTED: Record<string, string[]> = {
  Thread: [
    "id", "kind", "subject", "status", "permanent", "contextType", "contextId",
    "lastMessageAt", "firstStaffReplyAt", "conversationId", "createdAt", "updatedAt",
  ],
  ThreadParticipant: [
    "id", "threadId", "userId", "role", "invisible", "mutedAt", "lastReadAt",
    "acknowledgedAt", "joinedAt", "leftAt",
  ],
  EventLog: ["id", "type", "actorType", "actorId", "subjectType", "subjectId", "payload", "createdAt"],
  NotificationRule: [
    "id", "eventType", "audience", "audienceRef", "channels", "templateKey",
    "throttleMinutes", "dryRun", "enabled", "createdAt", "updatedAt",
  ],
  NotificationPreference: ["id", "userId", "eventType", "channels", "digest", "createdAt", "updatedAt"],
  EmailTemplate: [
    "id", "key", "subject", "bodyHtml", "bodyText", "variables", "enabled",
    "updatedById", "createdAt", "updatedAt",
  ],
  EmailTemplateVersion: [
    "id", "templateId", "version", "subject", "bodyHtml", "bodyText", "variables",
    "savedById", "savedAt",
  ],
  OutboundMessage: [
    "id", "channel", "templateKey", "toRef", "subject", "body", "status",
    "providerId", "error", "ruleId", "openedAt", "clickedAt", "sentAt", "createdAt",
  ],
  EmailSuppression: ["id", "address", "reason", "detail", "releasedAt", "releasedById", "createdAt"],
};

/**
 * Columns whose NULLABILITY the migration changes, and what it must become.
 *
 * Checked explicitly because getting one wrong is silent until the exact
 * moment it matters. `Message.conversationId` is the sharp one: if it is still
 * NOT NULL, support, team and broadcast threads can hold no messages at all —
 * three of the four thread kinds fail on their first send, at runtime, with a
 * not-null violation nobody saw coming.
 */
const MUST_BE_NULLABLE: Array<[table: string, column: string, why: string]> = [
  ["Message", "conversationId", "support/team/broadcast threads have no Conversation to point at"],
  ["Message", "threadId", "nullable for the whole migration, and after it"],
  ["Notification", "staffId", "a user-facing notification has no StaffMember"],
  ["Notification", "userId", "a staff notification has no User"],
  ["Thread", "conversationId", "support/team/broadcast threads have no Conversation"],
];

async function main() {
  const { prisma } = await import("@/lib/db");
  const problems: string[] = [];

  console.log("\n=== PHASE 7 SCHEMA VERIFICATION ===\n");

  /* ---- columns, per table ---------------------------------------------- */
  for (const [table, columns] of Object.entries(EXPECTED)) {
    // current_schema(), not 'public': this database's search_path is
    // ibgram_app, and a check hardcoding 'public' finds nothing and reports a
    // missing table that is in fact present.
    const rows = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1`,
      table,
    );
    const present = new Set(rows.map((r) => r.column_name));
    const missing = columns.filter((c) => !present.has(c));

    if (present.size === 0) {
      console.log(`${table.padEnd(24)} MISSING ENTIRELY`);
      problems.push(`${table} does not exist — the migration has not been applied`);
      continue;
    }

    console.log(`${table.padEnd(24)} ${present.size} columns, ${missing.length} missing`);
    if (missing.length > 0) {
      console.log(`${" ".repeat(24)} MISSING: ${missing.join(", ")}`);
      problems.push(`${table} is missing: ${missing.join(", ")}`);
    }
  }

  /* ---- the relaxed NOT NULLs ------------------------------------------- */
  console.log("\nNullable where it has to be:");
  for (const [table, column, why] of MUST_BE_NULLABLE) {
    const rows = await prisma.$queryRawUnsafe<Array<{ is_nullable: string }>>(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      table,
      column,
    );
    const label = `${table}.${column}`;

    /**
     * "Absent" and "NOT NULL" are different failures and must not read the
     * same.
     *
     * A missing row here means the column does not exist — the migration has
     * not run at all. Reporting that as "still NOT NULL" sends somebody
     * looking for an ALTER that was never the problem. The first version of
     * this script did exactly that for `Message.threadId`.
     */
    if (rows.length === 0) {
      console.log(`  ${label.padEnd(30)} column does not exist`);
      problems.push(`${label} does not exist — the migration has not been applied`);
      continue;
    }

    const nullable = rows[0]!.is_nullable === "YES";
    console.log(`  ${label.padEnd(30)} ${nullable ? "yes" : "NO — still NOT NULL"}`);
    if (!nullable) {
      problems.push(`${label} is still NOT NULL (${why})`);
    }
  }

  /* ---- the check constraint -------------------------------------------- */
  const checks = await prisma.$queryRawUnsafe<Array<{ constraint_name: string }>>(
    `SELECT tc.constraint_name
       FROM information_schema.table_constraints tc
      WHERE tc.table_schema = current_schema()
        AND tc.table_name = 'Notification'
        AND tc.constraint_type = 'CHECK'
        AND tc.constraint_name = 'Notification_one_recipient'`,
  );
  console.log(
    `\nNotification_one_recipient     ${checks.length > 0 ? "present" : "MISSING"}`,
  );
  if (checks.length === 0) {
    problems.push(
      "the Notification_one_recipient check is missing — a notification addressed to " +
        "nobody, or to both a staff member and a user, would be a legal row",
    );
  }

  /* ---- indexes ---------------------------------------------------------- */
  const indexes = await prisma.$queryRawUnsafe<Array<{ tablename: string; indexname: string }>>(
    `SELECT tablename, indexname FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename IN (${Object.keys(EXPECTED).map((t) => `'${t}'`).join(",")})
      ORDER BY tablename, indexname`,
  );
  console.log(`\nIndexes                        ${indexes.length}`);
  if (indexes.length < 25) {
    problems.push(`expected at least 25 indexes across the Phase 7 tables, found ${indexes.length}`);
  }

  /* ---- the real test: can Prisma read them? ---------------------------- */
  console.log("\nPrisma can query:");
  for (const [label, run] of [
    ["thread", () => prisma.thread.count()],
    ["threadParticipant", () => prisma.threadParticipant.count()],
    ["eventLog", () => prisma.eventLog.count()],
    ["notificationRule", () => prisma.notificationRule.count()],
    ["notificationPreference", () => prisma.notificationPreference.count()],
    ["emailTemplate", () => prisma.emailTemplate.count()],
    ["emailTemplateVersion", () => prisma.emailTemplateVersion.count()],
    ["outboundMessage", () => prisma.outboundMessage.count()],
    ["emailSuppression", () => prisma.emailSuppression.count()],
  ] as const) {
    try {
      console.log(`  ${label.padEnd(24)} yes (${await run()} rows)`);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`  ${label.padEnd(24)} NO - ${message}`);
      problems.push(`${label} is not queryable: ${message}`);
    }
  }

  /* ---- Phases 1-6 untouched -------------------------------------------- */
  console.log("\nPhases 1-6 still intact:");
  for (const [label, run] of [
    ["conversation", () => prisma.conversation.count()],
    ["message", () => prisma.message.count()],
    ["notification", () => prisma.notification.count()],
    ["automationRule", () => prisma.automationRule.count()],
    ["payment", () => prisma.payment.count()],
    ["ledgerEntry", () => prisma.ledgerEntry.count()],
    ["lead", () => prisma.lead.count()],
  ] as const) {
    try {
      console.log(`  ${label.padEnd(24)} ${await run()} rows`);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`  ${label.padEnd(24)} BROKEN - ${message}`);
      problems.push(`${label} broke: ${message}`);
    }
  }

  console.log("\n=== VERDICT ===\n");
  if (problems.length === 0) {
    console.log("  Phase 7 schema is correct and Phases 1-6 are unaffected.");
    console.log("");
    console.log("  Next: backfill the threads, then verify.");
    console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/threads/backfill.ts --write");
    console.log("    npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts\n");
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

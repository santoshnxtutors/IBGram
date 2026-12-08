/**
 * Does `Thread` hold exactly what `Conversation` holds?
 *
 * The gate on the §5.4 migration. Steps 3, 4 and 5 are each allowed to proceed
 * only after this has run clean for seven consecutive days, and the reason for
 * seven rather than one is that drift from dual-write does not appear on the
 * day you deploy it — it appears the first time a code path nobody tested
 * writes to one model and not the other. One clean run proves the backfill
 * worked. Seven prove the live traffic is not diverging.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts --json
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts --quiet
 *
 * The queries live in `src/lib/threads/verify.ts`, shared with the nightly
 * sweep (`src/lib/threads/verify-sweep.ts`) that runs them on the server once a
 * night and records each result in the audit log. This is the same check, on
 * demand.
 *
 * Read-only. Exit code 0 means no drift; 1 means drift, and the output names
 * every row.
 */
import { config } from "dotenv";

config();

const JSON_OUT = process.argv.includes("--json");
const QUIET = process.argv.includes("--quiet") || JSON_OUT;

function say(line: string) {
  if (!QUIET) console.log(line);
}

async function main() {
  // Imported after `config()`, so the client sees DATABASE_URL.
  const { prisma } = await import("@/lib/db");
  const { DRIFT_ROW_CAP, runThreadVerify } = await import("@/lib/threads/verify");

  say("\n=== THREAD MIGRATION VERIFIER ===\n");
  const report = await runThreadVerify();
  const { counts } = report;

  say("counts");
  say(`  conversations         ${counts.conversations}`);
  say(`  threads (total)       ${counts.threads}`);
  say(`  threads (tutoring)    ${counts.tutoringThreads}`);
  say(`  participants          ${report.participants}`);
  say(`  messages              ${counts.messages}`);
  say(`  messages linked       ${counts.linkedMessages}`);
  say(`  participants (tutor.) ${counts.tutoringParticipants}`);
  if (report.staffParticipants > 0) {
    say(`  staff joined/observing ${report.staffParticipants}  (not drift)`);
  }

  say(`\ncontent comparison`);
  say(
    `  conversations with drift   ${report.drift.length}${report.drift.length === DRIFT_ROW_CAP ? ` (capped at ${DRIFT_ROW_CAP})` : ""}`,
  );
  for (const row of report.drift) {
    if (row.problem.kind === "no-thread") {
      say(`  NO THREAD    conversation ${row.conversationId} (${row.sourceCount ?? 0} messages)`);
    } else if (row.problem.kind === "message-count") {
      say(
        `  COUNT        ${row.conversationId} -> ${row.threadId}: ` +
          `${row.sourceCount ?? 0} messages by conversation, ${row.threadCount ?? 0} by thread`,
      );
    } else {
      say(`  CONTENT      ${row.conversationId} -> ${row.threadId}: same count, different hash`);
    }
  }

  say(`\nmislinked messages           ${report.mislinked.length}`);
  for (const row of report.mislinked) {
    say(
      `  ${row.messageId} is in conversation ${row.messageConversation} ` +
        `but its thread belongs to ${row.threadConversation ?? "(none)"}`,
    );
  }

  say(`\nthreads missing a participant ${report.wrongParticipants.length}`);
  for (const row of report.wrongParticipants) say(`  thread ${row.threadId} is missing its ${row.missing}`);

  say(`\ntutoring threads with no source ${report.orphanThreads.length}`);
  for (const row of report.orphanThreads) say(`  thread ${row.id} is kind 'tutoring' with no conversationId`);

  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        {
          ok: report.ok,
          verdict: report.verdict,
          checkedAt: new Date().toISOString(),
          elapsedSeconds: report.elapsedSeconds,
          counts,
          problems: report.problems,
        },
        null,
        2,
      ),
    );
  } else {
    say("\n=== VERDICT ===\n");
    say(`  ${report.verdict}  (${report.elapsedSeconds}s)`);
    for (const p of report.problems.slice(0, 40)) say(`    - ${p}`);
    if (report.problems.length > 40) say(`    ... and ${report.problems.length - 40} more`);
    say("");
  }

  // From the same decision as the verdict line: a run that reports drift
  // cannot exit 0. This project has been bitten by a masked exit code twice.
  process.exitCode = report.ok ? 0 : 1;
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

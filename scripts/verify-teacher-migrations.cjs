/**
 * Which teacher-module tables exist, and which are still missing.
 *
 *   node scripts/verify-teacher-migrations.cjs
 *
 * Read-only: it asks `information_schema` and prints. It writes nothing, so it
 * is safe to run against production — which is what `DATABASE_URL` points at.
 *
 * `current_schema()` rather than `'public'`: this database's search_path is
 * `ibgram_app`, and a hardcoded 'public' reports every table as missing while
 * the application reads them perfectly well.
 */
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

/** Each migration, and the tables that prove it landed. */
const MIGRATIONS = [
  {
    file: "database/migrations/phase8/004-holidays.sql",
    tables: ["TeachingHoliday"],
    unlocks: "Tutor time off, and holiday-aware availability",
  },
  {
    file: "database/migrations/phase10/001-integrations.sql",
    tables: ["Integration", "IntegrationEvent"],
    unlocks: "The admin integrations hub (Search Console and other credentials)",
  },
  {
    file: "database/migrations/teacher/001-verification-and-proposals.sql",
    tables: ["StudentRequest", "TutorProposal"],
    unlocks: "ALL of T2 — the request feed, proposals and the work desk",
  },
  {
    file: "database/migrations/teacher/002-tutor-bank-account.sql",
    tables: ["TutorBankAccount"],
    unlocks: "T1 bank details, and the first payout",
  },
  {
    file: "database/migrations/teacher/003-tutor-payout-preferences.sql",
    tables: [],
    // The three columns the file ACTUALLY adds. An earlier version of this
    // checker looked for "payoutFrequency", which that migration has never
    // contained — so it reported PENDING against a database where all three
    // columns were present, and sent somebody to re-run a migration that had
    // already landed. A verifier must be read from the migration it verifies,
    // not from memory of what it probably does.
    columns: [
      ["Tutor", "payoutMethod"],
      ["Tutor", "payoutUpiId"],
      ["Tutor", "payoutMinimum"],
    ],
    unlocks: "T4 payout preferences",
  },
  {
    file: "database/migrations/teacher/004-lesson-templates-and-resources.sql",
    tables: ["LessonTemplate", "TutorResource", "ResourceLink"],
    unlocks: "T3 lesson plan templates and the resources library",
  },
  {
    file: "database/migrations/teacher/005-tutor-subscription.sql",
    tables: ["TutorSubscription"],
    unlocks: "IBGram Teacher Pro — past papers, breakouts, unlimited plans and resources",
  },
];

async function main() {
  const allTables = MIGRATIONS.flatMap((m) => m.tables);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
    allTables,
  );
  const present = new Set(rows.map((r) => r.table_name));

  const columnChecks = MIGRATIONS.flatMap((m) => m.columns ?? []);
  const columnPresent = new Set();
  for (const [table, column] of columnChecks) {
    const found = await prisma.$queryRawUnsafe(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      table,
      column,
    );
    if (found.length > 0) columnPresent.add(`${table}.${column}`);
  }

  let pending = 0;
  console.log("");
  for (const migration of MIGRATIONS) {
    const tablesOk = migration.tables.every((t) => present.has(t));
    const columnsOk = (migration.columns ?? []).every(([t, c]) => columnPresent.has(`${t}.${c}`));
    const applied = tablesOk && columnsOk;
    if (!applied) pending += 1;

    console.log(`${applied ? "  APPLIED " : "  PENDING "} ${migration.file}`);
    const missing = [
      ...migration.tables.filter((t) => !present.has(t)),
      ...(migration.columns ?? [])
        .filter(([t, c]) => !columnPresent.has(`${t}.${c}`))
        .map(([t, c]) => `${t}.${c}`),
    ];
    if (missing.length > 0) console.log(`             missing: ${missing.join(", ")}`);
    console.log(`             unlocks: ${migration.unlocks}`);
  }

  console.log("");
  console.log(
    pending === 0
      ? "  All teacher-module migrations are applied."
      : `  ${pending} of ${MIGRATIONS.length} still to run.`,
  );
  console.log("");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

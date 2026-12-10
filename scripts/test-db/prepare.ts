/**
 * Build the test database the integration suite and the e2e sweep run against.
 *
 *   TEST_DATABASE_URL=postgresql://ibgram:ibgram@localhost:5432/ibgram_test npx tsx scripts/test-db/prepare.ts
 *
 * Three steps, each the one production already uses, so the test database is
 * shaped like the real one rather than like a fixture somebody remembered:
 *
 *   1. `prisma db push` — the schema (Prisma creates the database if missing);
 *   2. `prisma db seed` — roles, permissions and the admin, as every deploy runs
 *      (it needs ADMIN_EMAIL, ADMIN_USERNAME and ADMIN_PASSWORD; CI passes
 *      throwaway ones);
 *   3. `scripts/dev-sandbox-tutor.ts --write` — the tutor `e2e/tutor-auth.setup.ts`
 *      signs in as, with a week of classes. Only when SANDBOX_TUTOR_PASSWORD is
 *      set, since that script refuses to invent one.
 *
 * Re-runnable: db push is a no-op on a current schema, and both seeds upsert.
 *
 * Every child process is handed the test database as DATABASE_URL explicitly.
 * Prisma and the seed fill a MISSING DATABASE_URL from `.env`, which on a
 * developer machine is production, so "unset" is never left to chance.
 */
import { spawnSync } from "node:child_process";

import { checkTestDatabase, offLimitsDatabaseUrls } from "./guard";

const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls());
if (!verdict.ok) {
  console.error(verdict.reason);
  process.exit(1);
}

const env = { ...process.env, DATABASE_URL: verdict.url };
const schema = ["--schema", "database/prisma/schema.prisma"];
const steps: Array<{ label: string; args: string[] }> = [
  { label: "schema", args: ["prisma", "db", "push", ...schema, "--skip-generate"] },
  { label: "seed", args: ["prisma", "db", "seed", ...schema] },
  ...(process.env.SANDBOX_TUTOR_PASSWORD
    ? [{ label: "sandbox tutor", args: ["tsx", "scripts/dev-sandbox-tutor.ts", "--write"] }]
    : []),
  // The student e2e/student-auth.setup.ts signs in as, booked against the
  // sandbox tutor, so it runs after it.
  ...(process.env.SANDBOX_STUDENT_PASSWORD
    ? [{ label: "sandbox student", args: ["tsx", "scripts/dev-sandbox-student.ts", "--write"] }]
    : []),
  // The viewer e2e/admin-access.spec.ts signs in as.
  ...(process.env.E2E_VIEWER_USERNAME ? [{ label: "e2e viewer", args: ["tsx", "scripts/test-db/seed-viewer.ts"] }] : []),
];

for (const step of steps) {
  console.log(`\n== ${step.label}: npx ${step.args.join(" ")}`);
  // `shell` on Windows only: npx is npx.cmd there, which spawn cannot run bare.
  const run = spawnSync("npx", step.args, { env, stdio: "inherit", shell: process.platform === "win32" });
  if (run.status !== 0) {
    console.error(`${step.label} failed (exit ${run.status ?? "signal"}). The test database is not ready.`);
    process.exit(run.status ?? 1);
  }
}

if (!process.env.SANDBOX_TUTOR_PASSWORD) {
  console.log("\nSANDBOX_TUTOR_PASSWORD is not set, so no sandbox tutor: the tutor e2e project cannot sign in.");
}
console.log("\nTest database ready.");

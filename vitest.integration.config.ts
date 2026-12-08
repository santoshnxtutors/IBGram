import { defineConfig, mergeConfig } from 'vitest/config'

import base from './vitest.config'

/**
 * Integration tests: the unit config, plus a real Postgres that is never production.
 *
 *   TEST_DATABASE_URL=postgresql://ibgram:ibgram@localhost:5432/ibgram_test npx tsx scripts/test-db/prepare.ts
 *   TEST_DATABASE_URL=postgresql://ibgram:ibgram@localhost:5432/ibgram_test npx vitest run --config vitest.integration.config.ts
 *
 * Files are named `*.integration.ts`, which the unit suite's default pattern
 * (`*.test.ts` / `*.spec.ts`) does not match, so `npm test` and the CI shards
 * never collect them.
 *
 * Without TEST_DATABASE_URL nothing is collected at all — not collected and
 * then skipped. Collecting a file imports it, it imports `@/lib/db`, and Prisma
 * fills a missing DATABASE_URL from `.env`, which is production. The setup
 * file then refuses any TEST_DATABASE_URL that could be production
 * (`scripts/test-db/guard.ts`) before a test file is imported.
 */
const enabled = Boolean(process.env.TEST_DATABASE_URL?.trim())

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: enabled ? ['src/**/*.integration.ts'] : [],
      passWithNoTests: true,
      environment: 'node',
      setupFiles: ['./vitest.integration.setup.ts'],
      // One database: files that each clean up after themselves must not
      // interleave.
      fileParallelism: false,
    },
  }),
)

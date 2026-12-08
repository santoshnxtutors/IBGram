import { checkTestDatabase, offLimitsDatabaseUrls } from './scripts/test-db/guard'

/**
 * Runs before each integration file is imported: point DATABASE_URL at the
 * test database, or stop.
 *
 * Throwing here fails the file before `@/lib/db` is ever loaded, so a refused
 * URL cannot fall through to the production one in `.env`.
 */
const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls())
if (!verdict.ok) throw new Error(verdict.reason)

process.env.DATABASE_URL = verdict.url

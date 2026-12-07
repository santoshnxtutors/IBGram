/**
 * A no-op stand-in for the `server-only` package.
 *
 * `src/lib/db.ts` imports `server-only`, which throws outside a React Server
 * Component — so any plain CLI script that reaches the Prisma client dies on
 * import. Vitest already aliases it to a stub for the same reason; this is the
 * same trick for `tsx`, wired up in `tsconfig.scripts.json`.
 *
 * Stubbing it rather than reimplementing the modules underneath is the point:
 * the backfill below runs the SAME `postPaymentToLedger` that production and
 * the tests use. A second copy written for the CLI would be the one thing
 * nobody tests and the first thing to drift.
 */
export {};

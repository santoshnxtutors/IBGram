import '@testing-library/jest-dom/vitest';

// Importing @prisma/client loads .env into process.env, and on a developer
// machine that holds production's INTEGRATION_ENCRYPTION_KEY: a unit test that
// reached a hub reader (src/lib/integrations/runtime.ts) with @/lib/db unmocked
// would then query the production Integration table. Set first, so dotenv
// leaves it alone; a test that needs a key stubs its own.
process.env.INTEGRATION_ENCRYPTION_KEY = '';

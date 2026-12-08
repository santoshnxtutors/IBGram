// @vitest-environment node
import { expect, it } from "vitest";

/**
 * Importing @prisma/client loads .env into process.env, and on a developer
 * machine that .env holds production's INTEGRATION_ENCRYPTION_KEY and
 * DATABASE_URL. `vitest.setup.ts` pins the key to "" first, so a unit test that
 * reaches a hub reader with @/lib/db unmocked (the reconcile route and webhook
 * retry tests do) falls back to .env instead of querying production.
 */
it("keeps the .env integration key out of unit tests, even after Prisma loads .env", async () => {
  await import("@prisma/client");
  expect(process.env.INTEGRATION_ENCRYPTION_KEY).toBe("");

  const { storedFields } = await import("./runtime");
  await expect(storedFields("razorpay", ["keyId", "keySecret"])).resolves.toBeNull();
});

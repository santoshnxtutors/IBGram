// Loads .env before the URL below is built; importing a module in a different order must not
// silently fall back to Prisma's default pool.
import "../config/env";
import { PrismaClient } from "@prisma/client";

/**
 * DATABASE_URL with this process's pool: BACKEND_PRISMA_CONNECTION_LIMIT connections (default 10)
 * and PRISMA_POOL_TIMEOUT seconds to wait for one (default 10), unless the URL already sets them.
 *
 * Its own limit, not the Next app's PRISMA_CONNECTION_LIMIT: both processes draw on the same
 * 100 Postgres slots, which another site shares, and each needs sizing on its own. Without
 * these, every worker opened Prisma's default 2 x cores + 1.
 */
export function pooledDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const url = env.DATABASE_URL?.trim();
  if (!url) return undefined;

  const extras: string[] = [];
  if (!url.includes("connection_limit=")) extras.push(`connection_limit=${env.BACKEND_PRISMA_CONNECTION_LIMIT?.trim() || "10"}`);
  if (!url.includes("pool_timeout=")) extras.push(`pool_timeout=${env.PRISMA_POOL_TIMEOUT?.trim() || "10"}`);
  if (!extras.length) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${extras.join("&")}`;
}

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

const datasourceUrl = pooledDatabaseUrl();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    ...(datasourceUrl ? { datasourceUrl } : {}),
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

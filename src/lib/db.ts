import "server-only";
import { PrismaClient } from "@prisma/client";

declare global {
  var __ibgramPrisma: PrismaClient | undefined;
}

/**
 * Build a Prisma client URL with a sized connection pool. Postgres allows
 * max_connections = 100 in total, shared with the backend and another site,
 * and the pool applies per Node.js process.
 *
 * Reads PRISMA_CONNECTION_LIMIT (default 10) and PRISMA_POOL_TIMEOUT in
 * seconds (default 10). A URL that already sets them is left alone.
 */
function buildConstrainedDatasourceUrl(): string | undefined {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return undefined;

  // Already explicitly configured? Don't touch it.
  if (url.includes("connection_limit=") && url.includes("pool_timeout=")) return url;

  // This one process serves every page, route, SSE tick and server action, so
  // a pool of 1-3 queued them all behind each other. Set PRISMA_CONNECTION_LIMIT
  // lower in a local .env that points at a shared database.
  const limit = process.env.PRISMA_CONNECTION_LIMIT?.trim() || "10";
  // Don't wait long for a connection: under overload a fast error beats a
  // request that hangs until nginx gives up on it.
  const poolTimeout = process.env.PRISMA_POOL_TIMEOUT?.trim() || "10";

  const extras: string[] = [];
  if (!url.includes("connection_limit=")) extras.push(`connection_limit=${limit}`);
  if (!url.includes("pool_timeout=")) extras.push(`pool_timeout=${poolTimeout}`);

  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${extras.join("&")}`;
}

const datasourceUrl = buildConstrainedDatasourceUrl();

const prisma =
  globalThis.__ibgramPrisma ??
  new PrismaClient({
    log: process.env.PRISMA_LOG_ERRORS === "true" ? ["error", "warn"] : [],
    ...(datasourceUrl ? { datasourceUrl } : {}),
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__ibgramPrisma = prisma;
}

export { prisma };
export default prisma;

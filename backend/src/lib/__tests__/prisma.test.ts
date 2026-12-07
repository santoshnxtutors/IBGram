import { describe, expect, it, vi } from "vitest";

// Neither .env nor a database: only the URL the client would be given is built here.
vi.mock("../../config/env", () => ({}));
vi.mock("@prisma/client", () => ({ PrismaClient: vi.fn() }));

const { pooledDatabaseUrl } = await import("../prisma");

const url = "postgresql://app:secret@127.0.0.1:5432/ibgram?schema=ibgram_app";

describe("the backend's database pool", () => {
  it("is 10 connections with a 10 s wait by default, whatever the Next app's own limit", () => {
    expect(pooledDatabaseUrl({ DATABASE_URL: url, PRISMA_CONNECTION_LIMIT: "3" })).toBe(`${url}&connection_limit=10&pool_timeout=10`);
  });

  it("takes BACKEND_PRISMA_CONNECTION_LIMIT and PRISMA_POOL_TIMEOUT, unless the URL already sets them", () => {
    expect(pooledDatabaseUrl({ DATABASE_URL: url, BACKEND_PRISMA_CONNECTION_LIMIT: "4", PRISMA_POOL_TIMEOUT: "5" })).toBe(
      `${url}&connection_limit=4&pool_timeout=5`,
    );
    const pinned = `${url}&connection_limit=2&pool_timeout=3`;
    expect(pooledDatabaseUrl({ DATABASE_URL: pinned, BACKEND_PRISMA_CONNECTION_LIMIT: "4" })).toBe(pinned);
  });
});

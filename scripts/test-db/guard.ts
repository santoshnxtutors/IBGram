/**
 * The one check between a test run and the production database.
 *
 * `DATABASE_URL` in this repo's `.env` is production, and it reaches it
 * through an SSH tunnel on 127.0.0.1 — so "the host is localhost" proves
 * nothing, and a guard built on it would wave production through. Two rules
 * instead, both of which a production URL fails:
 *
 *   1. The database's NAME must contain "test". Production's does not, so a
 *      production URL pasted into TEST_DATABASE_URL is refused, not written to.
 *   2. It must not be the same database (host, port, name) as any URL the
 *      caller passes as off-limits — the ambient DATABASE_URL and the ones in
 *      `.env` and `.env.local`.
 *
 * `checkTestDatabase` is pure, so `guard.test.ts` proves it without a database;
 * `offLimitsDatabaseUrls` gathers what it compares against. Shared by
 * `vitest.integration.setup.ts`, `scripts/test-db/prepare.ts` and
 * `playwright.config.ts`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "dotenv";

/**
 * Every DATABASE_URL a test run must not write to: the ones in `.env` and
 * `.env.local` (production, on a developer machine), and the ambient one —
 * unless it equals TEST_DATABASE_URL, which means a caller pointed everything
 * at the test database on purpose (the CI e2e job, or the integration setup
 * for an earlier file in the same worker). The name rule still applies then.
 */
export function offLimitsDatabaseUrls(root: string = process.cwd()): string[] {
  const ambient = process.env.DATABASE_URL;
  const fromFiles = [".env", ".env.local"].flatMap((file) => {
    try {
      const url = parse(readFileSync(path.join(root, file))).DATABASE_URL;
      return url ? [url] : [];
    } catch {
      return [];
    }
  });
  return [...(ambient && ambient !== process.env.TEST_DATABASE_URL ? [ambient] : []), ...fromFiles];
}

export type TestDatabaseVerdict = { ok: true; url: string } | { ok: false; reason: string };

function sameDatabase(a: URL, raw: string): boolean {
  let b: URL;
  try {
    b = new URL(raw.trim());
  } catch {
    return false;
  }
  return (
    a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
    (a.port || "5432") === (b.port || "5432") &&
    a.pathname === b.pathname
  );
}

export function checkTestDatabase(
  testUrl: string | undefined,
  offLimits: ReadonlyArray<string | undefined>,
): TestDatabaseVerdict {
  const raw = testUrl?.trim();
  if (!raw) return { ok: false, reason: "TEST_DATABASE_URL is not set, so there is no test database to use." };

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return { ok: false, reason: "TEST_DATABASE_URL is not a URL." };
  }
  if (target.protocol !== "postgresql:" && target.protocol !== "postgres:") {
    return { ok: false, reason: "TEST_DATABASE_URL must be a postgresql:// URL." };
  }

  const name = decodeURIComponent(target.pathname.replace(/^\//, ""));
  if (!/test/i.test(name)) {
    return {
      ok: false,
      reason: `TEST_DATABASE_URL names the database "${name || "(none)"}". A test database must have "test" in its name — that is what stops a production URL pasted here from being written to.`,
    };
  }

  if (offLimits.some((other) => other && sameDatabase(target, other))) {
    return {
      ok: false,
      reason: "TEST_DATABASE_URL is the same database as DATABASE_URL. Tests write and delete rows; point them at a database of their own.",
    };
  }

  return { ok: true, url: raw };
}

// @vitest-environment node
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkTestDatabase, offLimitsDatabaseUrls } from "./guard";

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Production on this project is `postgresql://…@127.0.0.1:5433/ibgram1` — a
 * tunnel, so it LOOKS local. Each test below is a way that URL, or a copy of
 * it, could have reached a test run that deletes rows.
 */
const PRODUCTION = "postgresql://app:secret@127.0.0.1:5433/ibgram1?schema=ibgram_app";

describe("checkTestDatabase", () => {
  it("accepts a database of its own, named as a test database", () => {
    const verdict = checkTestDatabase("postgresql://ibgram:ibgram@localhost:5432/ibgram_test", [PRODUCTION]);
    expect(verdict).toEqual({ ok: true, url: "postgresql://ibgram:ibgram@localhost:5432/ibgram_test" });
  });

  it("refuses when it is unset, rather than falling back to anything", () => {
    expect(checkTestDatabase(undefined, [PRODUCTION]).ok).toBe(false);
    expect(checkTestDatabase("   ", [PRODUCTION]).ok).toBe(false);
  });

  it("refuses the production URL pasted in, even though its host is 127.0.0.1", () => {
    const verdict = checkTestDatabase(PRODUCTION, [undefined]);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain('"ibgram1"');
  });

  it("refuses the same database as DATABASE_URL whatever it is called", () => {
    const shared = "postgresql://u:p@127.0.0.1:5433/ibgram_test";
    const verdict = checkTestDatabase(`${shared}?schema=public`, [`postgresql://other:pw@127.0.0.1:5433/ibgram_test`]);
    expect(verdict.ok).toBe(false);
  });

  it("treats a missing port as Postgres's default when comparing", () => {
    expect(
      checkTestDatabase("postgresql://u:p@db.internal/app_test", ["postgresql://x:y@db.internal:5432/app_test"]).ok,
    ).toBe(false);
  });

  it("refuses anything that is not Postgres", () => {
    expect(checkTestDatabase("mysql://u:p@localhost/app_test", []).ok).toBe(false);
    expect(checkTestDatabase("not a url", []).ok).toBe(false);
  });
});

describe("offLimitsDatabaseUrls", () => {
  const root = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "guard-"));
    writeFileSync(path.join(dir, ".env"), `DATABASE_URL="${PRODUCTION}"\n`);
    return dir;
  };

  it("includes the .env database even when the shell sets another one", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@localhost:5432/other");
    vi.stubEnv("TEST_DATABASE_URL", "postgresql://u:p@localhost:5432/ibgram_test");

    expect(offLimitsDatabaseUrls(root())).toEqual(["postgresql://u:p@localhost:5432/other", PRODUCTION]);
  });

  it("leaves out an ambient DATABASE_URL that is the test database on purpose", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@localhost:5432/ibgram_test");
    vi.stubEnv("TEST_DATABASE_URL", "postgresql://u:p@localhost:5432/ibgram_test");

    expect(offLimitsDatabaseUrls(root())).toEqual([PRODUCTION]);
  });
});

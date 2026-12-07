// @vitest-environment node
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const load = (suffix: string) => {
  const path = require.resolve("../../../ecosystem.config.js");
  delete require.cache[path];
  process.env.PM2_NAME_SUFFIX = suffix;
  try {
    return require(path).apps as Array<{ name: string; cron_restart?: string; autorestart: boolean; args: unknown }>;
  } finally {
    delete process.env.PM2_NAME_SUFFIX;
  }
};

describe("deploy config", () => {
  it("schedules one tick, only in the unsuffixed set, without the secret in args", () => {
    const tick = load("").filter((a) => a.name === "ibgram-tick");
    expect(tick).toHaveLength(1);
    expect(tick[0].cron_restart).toBe("*/5 * * * *");
    expect(tick[0].autorestart).toBe(false);
    expect(JSON.stringify(tick[0].args)).not.toMatch(/[A-Za-z0-9]{20}/);
    expect(load("-standby").some((a) => a.name.startsWith("ibgram-tick"))).toBe(false);
    expect(load("-2").some((a) => a.name.startsWith("ibgram-tick"))).toBe(false);
  });

  it("deploys after lint, the test slices and the build (the e2e sweep is manual) and the 403 smoke check fails", () => {
    const yml = readFileSync("../../../.github/workflows/deploy.yml".replace("../../../", ""), "utf8");
    expect(yml).toContain("needs: [lint, test, build]");
    expect(yml).not.toContain("needs.e2e.result");
    expect(yml).not.toMatch(/Vhost to proxy[^\n]*\n\s*exit 0/);
  });
});

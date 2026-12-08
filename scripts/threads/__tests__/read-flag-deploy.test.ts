// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The threads read flip is one config value, and it has to reach the server.
 *
 * Production's environment is rebuilt from the deploy step on every release,
 * so a key missing from the step's `env:` block or from the `emit_export` list
 * never arrives: setting `THREADS_READ_SOURCE` would have changed nothing, and
 * a server-side edit would be wiped by the next deploy. RUNBOOK step 4 now says
 * "set the repository variable and deploy"; this keeps that true.
 */
const yml = readFileSync(".github/workflows/deploy.yml", "utf8").replace(/\r\n/g, "\n");

describe("THREADS_READ_SOURCE in the deploy", () => {
  it("is read from a repository variable, with no default", () => {
    expect(yml).toMatch(/^\s+THREADS_READ_SOURCE: \$\{\{ vars\.THREADS_READ_SOURCE \}\}$/m);
  });

  it("is in the list of keys exported to the server", () => {
    const list = yml.match(/for key in \\\n([\s\S]*?); do\n\s+emit_export "\$key"/);
    expect(list).not.toBeNull();
    expect(list![1]!.split(/[\s\\]+/)).toContain("THREADS_READ_SOURCE");
  });
});

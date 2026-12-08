// @vitest-environment node
import { describe, expect, it } from "vitest";

import { regexMatchIndexes } from "../regex-worker";

describe("regexMatchIndexes", () => {
  it("returns the indexes of the texts that match, case-insensitively", async () => {
    const run = await regexMatchIndexes("^error: .*PAYMENT", ["Error: payment failed", "ok", "error: refund"]);
    expect(run).toEqual({ ok: true, hits: [0] });
  });

  it("stops a catastrophic pattern instead of hanging the process", async () => {
    const started = Date.now();
    const run = await regexMatchIndexes("(a+)+$", [`${"a".repeat(40)}b`], 300);
    expect(run.ok).toBe(false);
    expect(run.ok ? "" : run.reason).toMatch(/stopped/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("reports an invalid pattern as a failure, not a throw", async () => {
    const run = await regexMatchIndexes("([", ["x"]);
    expect(run.ok).toBe(false);
  });
});

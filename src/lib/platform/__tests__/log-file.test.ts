// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pm2LogFile, readAround, readTail, splitLines, TAIL_BYTE_CAP } from "../log-file";

describe("splitLines", () => {
  it("records the byte offset each line starts at, multibyte text included", () => {
    const buffer = Buffer.from("é first\r\nsecond\nthird", "utf8");
    expect(splitLines(buffer, 100, false, true)).toEqual([
      { offset: 100, text: "é first" },
      { offset: 110, text: "second" },
      { offset: 117, text: "third" },
    ]);
  });

  it("drops the leading fragment of a window that starts mid-line", () => {
    expect(splitLines(Buffer.from("ment\nwhole\n"), 50, true, true)).toEqual([{ offset: 55, text: "whole" }]);
    expect(splitLines(Buffer.from("no newline at all"), 50, true, true)).toEqual([]);
  });

  it("drops the trailing fragment of a window that stops before the end of the file", () => {
    expect(splitLines(Buffer.from("whole\npart"), 0, false, false)).toEqual([{ offset: 0, text: "whole" }]);
  });
});

describe("pm2LogFile", () => {
  it("only builds paths for configured apps and the two streams", () => {
    const previous = process.env.PLATFORM_PM2_APPS;
    process.env.PLATFORM_PM2_APPS = "ibgram-nextjs";
    try {
      expect(pm2LogFile("ibgram-nextjs", "error")).toMatch(/ibgram-nextjs-error\.log$/);
      expect(pm2LogFile("../../etc/passwd", "error")).toBeNull();
      expect(pm2LogFile("ibgram-nextjs", "secrets" as "error")).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.PLATFORM_PM2_APPS;
      else process.env.PLATFORM_PM2_APPS = previous;
    }
  });
});

describe("readTail and readAround", () => {
  let dir: string;
  let small: string;
  let big: string;
  const lines = Array.from({ length: 5 }, (_, index) => `2026-12-08 10:00:0${index}: line ${index}`);

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "app-log-"));
    small = path.join(dir, "small.log");
    writeFileSync(small, `${lines.join("\n")}\n`);
    big = path.join(dir, "big.log");
    // A file larger than the cap: the tail must not read all of it.
    writeFileSync(big, `${"x".repeat(TAIL_BYTE_CAP + 10)}\nlast line\n`);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a small file whole, from byte 0", async () => {
    const read = await readTail(small);
    expect(read.start).toBe(0);
    expect(read.lines.map((line) => line.text)).toEqual(lines);
  });

  it("caps a large file at the byte limit and drops the partial first line", async () => {
    const read = await readTail(big);
    expect(read.start).toBeGreaterThan(0);
    expect(read.lines).toEqual([{ offset: TAIL_BYTE_CAP + 11, text: "last line" }]);
  });

  it("reads around an offset, and reports an offset past the end as gone", async () => {
    const offset = lines[0]!.length + 1 + lines[1]!.length + 1;
    const read = await readAround(small, offset);
    expect(read?.lines.find((line) => line.offset === offset)?.text).toBe(lines[2]);
    expect(await readAround(small, 10_000)).toBeNull();
  });

  it("throws the fs error for a missing file, for the caller to explain", async () => {
    await expect(readTail(path.join(dir, "missing.log"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

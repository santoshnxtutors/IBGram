import { describe, expect, it } from "vitest";

import {
  appLogHref,
  filterByLevel,
  filterByTime,
  hasNestedRepeat,
  normaliseStamp,
  parseAppLogQuery,
  permalinkHref,
  redactEntry,
  redactLogText,
  regexRefusal,
  sliceText,
  textMatches,
  type AppLogEntry,
} from "../app-log";
import { parsePm2Log } from "../log-parser";

const APPS = ["ibgram-nextjs", "ibgram-backend"];

function entry(partial: Partial<AppLogEntry>): AppLogEntry {
  return { offset: 0, stamp: null, level: "info", process: null, message: "", stack: [], ...partial };
}

describe("redactLogText", () => {
  it.each([
    ["password=hunter22 next", "password=[redacted] next"],
    ['{"accessToken":"abc.def-123","ok":true}', '{"accessToken":"[redacted]","ok":true}'],
    ["DB_PASSWORD: s3cr3t!", "DB_PASSWORD: [redacted]"],
    ["Authorization: Bearer abcdef0123456789", "Authorization: Bearer [redacted]"],
    ["postgres://ibgram:Sup3rS3cret@127.0.0.1:5432/ibgram", "postgres://ibgram:[redacted]@127.0.0.1:5432/ibgram"],
    ["key AKIAABCDEFGHIJKLMNOP used", "key [redacted aws key] used"],
    ["rzp_live_AbCdEf123456 failed", "rzp_live_[redacted] failed"],
    ["openai sk-abcdefghijklmnopqrstuv", "openai [redacted api key]"],
  ])("redacts %s", (input, output) => {
    expect(redactLogText(input)).toBe(output);
  });

  it("redacts a JWT wherever it appears", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl";
    expect(redactLogText(`session ${jwt} expired`)).toBe("session [redacted jwt] expired");
  });

  it("redacts a private key block logged on one line", () => {
    const key = "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg\\n-----END PRIVATE KEY-----";
    expect(redactLogText(`loaded ${key} ok`)).toBe("loaded [redacted private key] ok");
  });

  it("masks addresses the way the rest of the console does", () => {
    expect(redactLogText("mail to priya.shah@example.com bounced")).toBe("mail to p***@example.com bounced");
  });

  it("leaves ordinary text and non-secret keys alone", () => {
    const line = "GET /tutors?page=2 status=200 took=41ms";
    expect(redactLogText(line)).toBe(line);
    const json = '{"url":"https://www.ibgram.com/tutors?page=2","request":"GET / HTTP/1.1"}';
    expect(redactLogText(json)).toBe(json);
  });

  it.each([
    [
      'request: "GET /reset-password?token=abc123def456 HTTP/1.1", host: "www.ibgram.com"',
      'request: "GET /reset-password?token=[redacted] HTTP/1.1", host: "www.ibgram.com"',
    ],
    [
      '{"level":"info","url":"https://www.ibgram.com/reset?token=abc123def456","ms":3}',
      '{"level":"info","url":"https://www.ibgram.com/reset?token=[redacted]","ms":3}',
    ],
    ["redirect url=https://x.io/reset?token=abc123def456 done", "redirect url=https://x.io/reset?token=[redacted] done"],
  ])("finds a secret inside a non-secret key's value: %s", (input, output) => {
    expect(redactLogText(input)).toBe(output);
  });

  it("redacts the stack as well as the message", () => {
    const redacted = redactEntry({
      ...parsePm2Log("2026-12-08 10:00:00: boom token=abc123\n    at x (y.js:1:1) password=p")[0]!,
    });
    expect(redacted.message).toBe("boom token=[redacted]");
    expect(redacted.stack).toEqual(["    at x (y.js:1:1) password=[redacted]"]);
  });
});

describe("regexRefusal", () => {
  it("allows ordinary patterns", () => {
    expect(regexRefusal("timeout|ECONNRESET")).toBeNull();
    expect(regexRefusal("^Error: .*payment")).toBeNull();
    expect(regexRefusal("[(+]x")).toBeNull();
    expect(regexRefusal("\\(a+\\)+")).toBeNull();
  });

  it.each(["(a+)+$", "(a*)*b", "(a|aa)+", "((ab)+c)+", "(.*x){9}", "(?:\\d+)*z"])(
    "refuses the nested repeat %s",
    (pattern) => {
      expect(hasNestedRepeat(pattern)).toBe(true);
      expect(regexRefusal(pattern)).toMatch(/exponential/);
    },
  );

  it("refuses back-references", () => {
    expect(regexRefusal("(a)\\1")).toMatch(/Back-references/);
    expect(regexRefusal("(?<x>a)\\k<x>")).toMatch(/Back-references/);
  });

  it("refuses too many repeats and too long a pattern", () => {
    expect(regexRefusal("a*b*c*d*e*f*g*")).toMatch(/More than 6 repeats/);
    expect(regexRefusal("x".repeat(201))).toMatch(/under 200/);
  });

  it("explains an invalid pattern instead of throwing", () => {
    expect(regexRefusal("([")).toMatch(/not a valid regular expression/);
  });

  it("does not read a lazy marker or a group modifier as a repeat", () => {
    expect(hasNestedRepeat("(?:abc)+")).toBe(false);
    expect(hasNestedRepeat("(a+?)")).toBe(false);
  });
});

describe("parseAppLogQuery", () => {
  it("falls back to safe defaults for anything unrecognised", () => {
    const query = parseAppLogQuery(
      { app: "../../etc/passwd", stream: "secrets", level: "debug", tail: "99999", at: "-1", mode: "x" },
      APPS,
    );
    expect(query).toMatchObject({
      app: "ibgram-nextjs",
      stream: "error",
      level: "all",
      mode: "text",
      tail: 500,
      at: null,
      follow: false,
    });
  });

  it("reads a full query", () => {
    const query = parseAppLogQuery(
      {
        app: "ibgram-backend",
        stream: "out",
        level: "warn",
        mode: "regex",
        q: "  timeout  ",
        from: "2026-12-08T10:00",
        to: "2026-12-08 11:30:15",
        tail: "2000",
        at: "4096",
        follow: "1",
      },
      APPS,
    );
    expect(query).toEqual({
      app: "ibgram-backend",
      stream: "out",
      level: "warn",
      mode: "regex",
      q: "timeout",
      from: "2026-12-08 10:00:00",
      to: "2026-12-08 11:30:15",
      tail: 2000,
      at: 4096,
      follow: true,
    });
  });

  it("caps the search term", () => {
    expect(parseAppLogQuery({ q: "y".repeat(500) }, APPS).q).toHaveLength(200);
  });

  it("builds links that round-trip and permalinks that anchor", () => {
    const query = parseAppLogQuery({ app: "ibgram-backend", level: "error", q: "a&b" }, APPS);
    expect(appLogHref(query)).toBe("/admin/logs/app/?app=ibgram-backend&level=error&q=a%26b");
    expect(appLogHref(query, { follow: true })).toContain("follow=1");
    expect(permalinkHref(query, 812)).toBe("/admin/logs/app/?app=ibgram-backend&stream=error&at=812#L812");
  });
});

describe("filters", () => {
  const entries = [
    entry({ offset: 1, level: "info", stamp: "2026-12-08 09:59:59", message: "booted" }),
    entry({ offset: 2, level: "warn", stamp: "2026-12-08 10:00:00", message: "slow query" }),
    entry({ offset: 3, level: "error", stamp: "2026-12-08 10:30:00", message: "payment failed", stack: ["at pay (x.js:1:1)"] }),
    entry({ offset: 4, level: "error", stamp: null, message: "no stamp" }),
  ];

  it("filters by minimum level", () => {
    expect(filterByLevel(entries, "all")).toHaveLength(4);
    expect(filterByLevel(entries, "warn").map((row) => row.offset)).toEqual([2, 3, 4]);
    expect(filterByLevel(entries, "error").map((row) => row.offset)).toEqual([3, 4]);
  });

  it("filters by time as text in the log's own clock, dropping unstamped entries once bounded", () => {
    expect(filterByTime(entries, "", "")).toHaveLength(4);
    expect(filterByTime(entries, "2026-12-08 10:00:00", "").map((row) => row.offset)).toEqual([2, 3]);
    expect(filterByTime(entries, "", "2026-12-08 10:00:00").map((row) => row.offset)).toEqual([1, 2]);
  });

  it("searches message and stack, case-insensitively", () => {
    expect(textMatches(entries, "PAY (X.JS").map((row) => row.offset)).toEqual([3]);
  });

  it("cannot find a secret, because the search runs over redacted text", () => {
    const redacted = parsePm2Log("2026-12-08 10:00:00: login password=hunter22", "error").map(redactEntry);
    expect(textMatches(redacted, "hunter22")).toEqual([]);
    expect(textMatches(redacted, "password=[redacted]")).toHaveLength(1);
  });

  it("writes a slice in file order with stack lines under their entry", () => {
    expect(sliceText([entries[0]!, entries[2]!])).toBe(
      "2026-12-08 09:59:59: booted\n2026-12-08 10:30:00: payment failed\nat pay (x.js:1:1)\n",
    );
    expect(sliceText([])).toBe("");
  });

  it("normalises the stamp shapes it accepts and rejects the rest", () => {
    expect(normaliseStamp("2026-12-08T10:00")).toBe("2026-12-08 10:00:00");
    expect(normaliseStamp("yesterday")).toBe("");
  });
});

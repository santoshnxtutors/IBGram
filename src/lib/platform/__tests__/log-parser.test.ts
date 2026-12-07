import { describe, expect, it } from "vitest";

import {
  isBotAgent,
  parseNginxAccessLine,
  parseNginxTime,
  parsePm2Log,
  summariseAccessLog,
} from "../log-parser";

const GOOD =
  '66.249.66.1 - - [14/Nov/2026:03:12:44 +0530] "GET /gurgaon/ib-maths-tutor/?q=1 HTTP/1.1" 200 48213 "https://ibgram.com/" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"';

describe("parseNginxAccessLine", () => {
  it("reads a combined line", () => {
    const entry = parseNginxAccessLine(GOOD);
    expect(entry).not.toBeNull();
    expect(entry!.ip).toBe("66.249.66.1");
    expect(entry!.method).toBe("GET");
    expect(entry!.path).toBe("/gurgaon/ib-maths-tutor/");
    expect(entry!.query).toBe("q=1");
    expect(entry!.protocol).toBe("HTTP/1.1");
    expect(entry!.status).toBe(200);
    expect(entry!.bytes).toBe(48213);
    expect(entry!.referer).toBe("https://ibgram.com/");
    expect(entry!.time?.toISOString()).toBe("2026-11-13T21:42:44.000Z");
  });

  it("reads the request time when the vhost appends one", () => {
    const tagged = parseNginxAccessLine(`${GOOD} rt=0.482`);
    expect(tagged?.requestMs).toBe(482);
    const bare = parseNginxAccessLine(`${GOOD} 1.25`);
    expect(bare?.requestMs).toBe(1250);
    expect(parseNginxAccessLine(GOOD)?.requestMs).toBeNull();
  });

  it('reads "-" for bytes and referer as absence, not as a value', () => {
    const entry = parseNginxAccessLine(
      '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "HEAD / HTTP/1.1" 304 - "-" "-"',
    );
    expect(entry?.bytes).toBe(0);
    expect(entry?.referer).toBeNull();
    expect(entry?.userAgent).toBeNull();
  });

  it("survives a request line containing an escaped quote", () => {
    const entry = parseNginxAccessLine(
      '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /a\\"b HTTP/1.1" 400 0 "-" "sqlmap"',
    );
    expect(entry?.status).toBe(400);
    expect(entry?.userAgent).toBe("sqlmap");
  });

  it("keeps a request line with no method rather than guessing one", () => {
    const entry = parseNginxAccessLine('1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "-" 400 0 "-" "-"');
    expect(entry?.method).toBeNull();
    expect(entry?.path).toBe("-");
  });

  it.each([
    ["an empty line", ""],
    ["whitespace", "   "],
    ["prose", "the log rotated here"],
    ["a truncated write", '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /x HTT'],
    ["binary junk", "\u0000\u0001\u0002\u0003"],
    ["an impossible status", '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /x HTTP/1.1" 999 0 "-" "-"'],
  ])("returns null for %s instead of throwing", (_label, line) => {
    expect(() => parseNginxAccessLine(line)).not.toThrow();
    expect(parseNginxAccessLine(line)).toBeNull();
  });

  it("returns null rather than throwing when handed a non-string", () => {
    expect(parseNginxAccessLine(undefined as unknown as string)).toBeNull();
    expect(parseNginxAccessLine(null as unknown as string)).toBeNull();
  });
});

describe("parseNginxTime", () => {
  it("applies the offset", () => {
    expect(parseNginxTime("14/Nov/2026:03:12:44 +0530")?.toISOString()).toBe("2026-11-13T21:42:44.000Z");
    expect(parseNginxTime("14/Nov/2026:03:12:44")?.toISOString()).toBe("2026-11-14T03:12:44.000Z");
  });

  it("returns null for a month that does not exist", () => {
    expect(parseNginxTime("14/Zzz/2026:03:12:44 +0000")).toBeNull();
    expect(parseNginxTime("not a date")).toBeNull();
  });
});

describe("isBotAgent", () => {
  it("spots crawlers and tooling, and leaves a browser alone", () => {
    expect(isBotAgent("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBotAgent("curl/8.4.0")).toBe(true);
    expect(isBotAgent("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15")).toBe(false);
    expect(isBotAgent(null)).toBe(false);
  });
});

describe("summariseAccessLog", () => {
  const lines = [
    GOOD,
    `${GOOD} rt=2.5`,
    '203.0.113.9 - - [14/Nov/2026:03:13:44 +0530] "GET /admin/platform HTTP/1.1" 500 0 "-" "Mozilla/5.0 (X11; Linux)" rt=0.900',
    '203.0.113.9 - - [14/Nov/2026:03:14:44 +0530] "GET /missing HTTP/1.1" 404 0 "-" "Mozilla/5.0 (X11; Linux)"',
    "-- rotated --",
    "",
    '203.0.113.9 - - [14/Nov/2026:03:15:44 +0530] "GET /missing HTTP/1.1" 301 0 "-" "Mozilla/5.0 (X11; Linux)"',
  ];

  it("counts what it could not parse instead of losing the file", () => {
    const summary = summariseAccessLog(lines);
    // The junk line sits in the MIDDLE: if a bad line aborted the read, the two
    // entries after it would be missing and the counts would still look sane.
    expect(summary.parsed).toBe(5);
    expect(summary.malformed).toBe(1);
    expect(summary.statusClasses).toEqual({ "2xx": 2, "3xx": 1, "4xx": 1, "5xx": 1, other: 0 });
  });

  it("never throws on a file of pure junk", () => {
    const junk = ["\u0000\u0001", "GET /", "{}", "   ", "<<<>>>"];
    expect(() => summariseAccessLog(junk)).not.toThrow();
    const summary = summariseAccessLog(junk);
    expect(summary.parsed).toBe(0);
    expect(summary.malformed).toBe(4);
    expect(summary.topPaths).toEqual([]);
  });

  it("ranks paths and timings, and reports the cap it applied", () => {
    const summary = summariseAccessLog(lines);
    expect(summary.topPaths[0]).toEqual({ path: "/gurgaon/ib-maths-tutor/", hits: 2 });
    expect(summary.slowestPaths[0]).toMatchObject({ path: "/gurgaon/ib-maths-tutor/", worstMs: 2500 });
    expect(summary.caps).toEqual({ topPaths: 10, slowestPaths: 10, problems: 25 });
  });

  it("keeps the newest problems first and separates bot traffic", () => {
    const summary = summariseAccessLog(lines);
    expect(summary.problems.map((problem) => problem.status)).toEqual([404, 500]);
    expect(summary.botHits).toBe(2);
  });

  it("caps the problem sample at 25 and keeps the newest", () => {
    const many = Array.from(
      { length: 40 },
      (_, index) =>
        `1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /p${index} HTTP/1.1" 500 0 "-" "Mozilla/5.0"`,
    );
    const summary = summariseAccessLog(many);
    expect(summary.problems).toHaveLength(summary.caps.problems);
    expect(summary.problems[0]!.path).toBe("/p39");
  });

  it("derives a rate only when the window is at least a minute", () => {
    expect(summariseAccessLog(lines).perMinute).toBe(1.7);
    expect(summariseAccessLog([GOOD]).perMinute).toBeNull();
  });
});

describe("parsePm2Log", () => {
  const log = [
    "2026-11-14T03:12:44: Server listening on 3005",
    "2026-11-14T03:12:45: Error: connect ECONNREFUSED 127.0.0.1:5432",
    "    at TCPConnectWrap.afterConnect (node:net:1595:16)",
    "    at Socket.emit (node:events:518:28)",
    "    ... 3 more",
    "2026-11-14T03:12:46: ready",
  ].join("\n");

  it("attaches a stack trace to the line that threw", () => {
    const entries = parsePm2Log(log);
    expect(entries).toHaveLength(3);
    expect(entries[1]!.level).toBe("error");
    expect(entries[1]!.stack).toHaveLength(3);
    expect(entries[1]!.stack[2]).toBe("    ... 3 more");
    expect(entries[2]!.message).toBe("ready");
  });

  it("reads the pm2 combined-stream prefix", () => {
    const entries = parsePm2Log("0|ibgram-nextjs | 2026-11-14T03:12:44: boom WARN here");
    expect(entries[0]!.process).toBe("ibgram-nextjs");
    expect(entries[0]!.message).toBe("boom WARN here");
    expect(entries[0]!.level).toBe("warn");
  });

  it("takes the level from the file when the line does not say", () => {
    expect(parsePm2Log("plain line", "error")[0]!.level).toBe("error");
    expect(parsePm2Log("plain line")[0]!.level).toBe("info");
  });

  it("keeps an orphan trace line rather than dropping it", () => {
    // A tail that begins mid-exception has no entry to attach to. Dropping the
    // line would hide the only evidence the tail contains.
    const entries = parsePm2Log("    at Socket.emit (node:events:518:28)\n2026-11-14T03:12:46: ready");
    expect(entries).toHaveLength(2);
    expect(entries[0]!.message).toBe("    at Socket.emit (node:events:518:28)");
  });

  it("handles CRLF, blank lines and an unparseable stamp without throwing", () => {
    expect(() => parsePm2Log("a\r\n\r\nb\r\n")).not.toThrow();
    expect(parsePm2Log("a\r\n\r\nb\r\n")).toHaveLength(2);
    expect(parsePm2Log("")).toEqual([]);
    expect(parsePm2Log(undefined as unknown as string)).toEqual([]);
  });
});

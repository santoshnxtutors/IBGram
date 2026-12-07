import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// platform-admin.ts constructs the Prisma client at import time, and these
// tests are about markup, not about the database. Stubbed rather than skipped:
// sections.tsx imports its thresholds from that module, and the point of the
// file is that the numbers on screen are the documented ones.
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));

import { summariseAccessLog } from "@/lib/platform/log-parser";

import {
  CertificatePanel,
  Degradable,
  DeployTable,
  DiskPanel,
  EmailPanel,
  LogPanel,
  PostgresPanel,
  ProcessList,
  ScheduleTable,
  TrafficPanel,
  formatBytes,
  formatDuration,
} from "../sections";
import type { Maybe, PostgresStats, ProcessRow } from "../../_lib/platform-admin";

const text = (node: React.ReactElement) =>
  renderToStaticMarkup(node)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const STATS: PostgresStats = {
  maxConnections: 100,
  serverTotal: 91,
  total: 85,
  active: 4,
  idle: 78,
  idleInTransaction: 3,
  longestTxnSeconds: 420,
  indexHitPercent: 99.4,
  databaseSize: "412 MB",
  database: "ibgram",
  schema: "ibgram_app",
  serverVersion: "16.13",
};

describe("Degradable", () => {
  it("renders the reason a surface is missing, never an empty box", () => {
    const result: Maybe<{ stats: PostgresStats }> = {
      ok: false,
      reason: "Agent not reachable at http://127.0.0.1:4310 (fetch failed).",
    };
    const markup = text(
      <Degradable result={result} title="Process health is not available">
        {() => <p>never rendered</p>}
      </Degradable>,
    );
    expect(markup).toContain("Process health is not available");
    expect(markup).toContain("Agent not reachable");
    expect(markup).not.toContain("never rendered");
  });

  it("renders the data when there is data", () => {
    const result: Maybe<{ stats: PostgresStats }> = { ok: true, stats: STATS };
    expect(text(<Degradable result={result} title="x">{(data) => <p>{data.stats.database}</p>}</Degradable>)).toContain(
      "ibgram",
    );
  });
});

describe("PostgresPanel", () => {
  it("says so when connections are over the alert line", () => {
    const markup = text(<PostgresPanel stats={STATS} />);
    expect(markup).toContain("85 of 100");
    expect(markup).toContain("Above the 80-connection alert line");
    expect(markup).toContain("Holding locks and a slot");
    expect(markup).toContain("ibgram_app");
  });

  it("flags a ceiling that is not the documented 100", () => {
    const markup = text(<PostgresPanel stats={{ ...STATS, maxConnections: 200, total: 12 }} />);
    expect(markup).toContain("max_connections = 200");
  });

  it("states that nothing here can terminate a backend", () => {
    expect(text(<PostgresPanel stats={STATS} />)).toContain("Nothing on this page can terminate a backend");
  });
});

describe("ProcessList", () => {
  const base: ProcessRow = {
    name: "ibgram-nextjs",
    pid: 1234,
    status: "online",
    restarts: 2,
    unstableRestarts: 0,
    uptimeMs: 7_200_000,
    cpu: 3,
    memoryBytes: 512 * 1024 * 1024,
    looping: false,
  };

  it("names a restart loop rather than printing a number", () => {
    const markup = text(<ProcessList processes={[base, { ...base, name: "ibgram-backend", looping: true, restarts: 44 }]} />);
    expect(markup).toContain("ibgram-nextjs");
    expect(markup).toContain("restart loop");
    expect(markup).toContain("512 MB");
  });

  it("reads an empty pm2 list as the app being down, not as an empty list", () => {
    expect(text(<ProcessList processes={[]} />)).toContain("the app is down, not that the list is empty");
  });
});

describe("TrafficPanel", () => {
  const lines = [
    '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /a HTTP/1.1" 200 10 "-" "Mozilla/5.0" rt=0.100',
    '1.2.3.4 - - [14/Nov/2026:03:14:44 +0000] "GET /b HTTP/1.1" 500 0 "-" "Mozilla/5.0" rt=3.000',
    "junk that is not a log line",
  ];

  it("says how much it read, what it skipped, and where the lists are cut", () => {
    const summary = summariseAccessLog(lines);
    const markup = text(<TrafficPanel traffic={{ ...summary, file: "/var/log/nginx/access.log", truncated: true }} />);
    expect(markup).toContain("1 line did not parse");
    expect(markup).toContain("the file is longer than the tail");
    expect(markup).toContain("capped at the top 10");
    expect(markup).toContain("newest 25");
    expect(markup).toContain("3000 ms");
  });

  it("explains an empty timing column instead of showing a blank one", () => {
    const summary = summariseAccessLog([
      '1.2.3.4 - - [14/Nov/2026:03:12:44 +0000] "GET /a HTTP/1.1" 200 10 "-" "Mozilla/5.0"',
    ]);
    expect(text(<TrafficPanel traffic={{ ...summary, file: "x", truncated: false }} />)).toContain(
      "does not log request time",
    );
  });
});

describe("LogPanel", () => {
  it("says the tail is capped and is not a search", () => {
    const markup = text(
      <LogPanel
        log={{
          file: "/home/ibgram/.pm2/logs/ibgram-nextjs-error.log",
          truncated: false,
          shown: 40,
          cap: 40,
          entries: [
            {
              time: new Date("2026-11-14T03:12:45Z"),
              level: "error",
              process: "ibgram-nextjs",
              message: "Error: connect ECONNREFUSED",
              stack: ["    at TCPConnectWrap.afterConnect"],
            },
          ],
        }}
        emptyDetail="unused"
      />,
    );
    expect(markup).toContain("Showing 40, capped at 40");
    expect(markup).toContain("This is a tail, not a search");
    expect(markup).toContain("1 more line of stack");
  });

  it("explains an empty log instead of showing an empty box", () => {
    const markup = text(
      <LogPanel
        log={{ file: "x", truncated: false, shown: 0, cap: 40, entries: [] }}
        emptyDetail="ibgram-nextjs has written nothing to its error stream in this tail."
      />,
    );
    expect(markup).toContain("written nothing to its error stream");
  });
});

describe("EmailPanel", () => {
  it("is honest that the quota is not live", () => {
    const markup = text(
      <EmailPanel
        email={{
          windowHours: 24,
          sent: 980,
          bounced: 40,
          complained: 1,
          failed: 2,
          suppressedSends: 7,
          bouncePercent: 3.92,
          complaintPercent: 0.1,
          activeSuppressions: 112,
          dailyQuota: null,
        }}
      />,
    );
    expect(markup).toContain("not reported");
    expect(markup).toContain("no AWS SDK");
    expect(markup).toContain("SES reviews above 5%");
    expect(markup).toContain("SES reviews above 0.1%");
  });
});

describe("the remaining surfaces", () => {
  it("explains an unwatched certificate list", () => {
    expect(text(<CertificatePanel certificates={[]} />)).toContain("PLATFORM_TLS_CERTS");
  });

  it("counts down a certificate", () => {
    const markup = text(
      <CertificatePanel
        certificates={[{ domain: "www.ibgram.com", expiresAt: new Date("2026-12-01"), daysLeft: 9, error: null }]}
      />,
    );
    expect(markup).toContain("9 days left");
    expect(markup).toContain("14 days is the line");
  });

  it("explains a missing disk reading", () => {
    expect(text(<DiskPanel disk={null} />)).toContain("nothing to read");
  });

  it("draws disk usage against the 85% line", () => {
    const markup = text(
      <DiskPanel disk={{ mount: "/", totalBytes: 100 * 1024 ** 3, usedBytes: 88 * 1024 ** 3, usedPercent: 88 }} />,
    );
    expect(markup).toContain("88% used");
    expect(markup).toContain("alert line is 85%");
  });

  it("says the deploy table is capped", () => {
    expect(text(<DeployTable runs={[]} repo="owner/repo" cap={10} />)).toContain("10 most recent runs");
  });

  it("says the schedule table is capped when it is, and that it is not when it is not", () => {
    const jobs = [
      {
        id: "a",
        name: "Weekly leads",
        cadence: "weekly",
        active: true,
        lastRunAt: null,
        nextRunAt: null,
        lastError: null,
      },
    ];
    expect(text(<ScheduleTable jobs={jobs} total={60} cap={25} />)).toContain("Showing the first 25 of 60");
    expect(text(<ScheduleTable jobs={jobs} total={1} cap={25} />)).toContain("All 1 scheduled job");
  });
});

describe("formatters", () => {
  it("never prints NaN", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(90_000)).toBe("1m 30s");
  });
});

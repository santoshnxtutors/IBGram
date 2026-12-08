import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// platform-admin.ts constructs the Prisma client at import time, and these
// tests are about markup, not about the database. Stubbed rather than skipped:
// sections.tsx imports its thresholds from that module, and the point of the
// file is that the numbers on screen are the documented ones.
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
// JobControls (inside JobsTable) asks for the router to refresh after a change.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { summariseAccessLog } from "@/lib/platform/log-parser";

import {
  AlertsPanel,
  AwsPanel,
  CertificatePanel,
  Degradable,
  DeployTable,
  DiskPanel,
  EmailPanel,
  JobsTable,
  LogPanel,
  PostgresDetailPanel,
  PostgresPanel,
  ProcessList,
  QueueSummary,
  ScheduleTable,
  TrafficPanel,
  formatBytes,
  formatDuration,
} from "../sections";
import {
  PG_STAT_STATEMENTS_HOW_TO,
  type Maybe,
  type PlatformJobRow,
  type PostgresDetail,
  type PostgresStats,
  type ProcessRow,
} from "../../_lib/platform-admin";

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
    // The live figure is read from SES now, in the AWS usage section.
    expect(markup).toContain("under AWS usage below");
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

describe("AlertsPanel", () => {
  const at = new Date("2026-12-08T10:00:00Z");
  it("lists open alerts with what and where, and states every threshold it checks", () => {
    const markup = text(
      <AlertsPanel
        open={[
          {
            id: "a1",
            kind: "tls_expiry",
            key: "ibgram.com",
            severity: "critical",
            message: "The certificate for ibgram.com expires in 2 days (alert at 14).",
            createdAt: at,
            lastSeenAt: at,
            resolvedAt: null,
          },
        ]}
        recent={[]}
        cap={50}
      />,
    );
    expect(markup).toContain("TLS certificate · ibgram.com");
    expect(markup).toContain("expires in 2 days");
    expect(markup).toContain("Postgres connections above 80");
    expect(markup).toContain("disk above 85%");
  });

  it("does not read an empty list as all-clear without saying what that means", () => {
    expect(text(<AlertsPanel open={[]} recent={[]} cap={50} />)).toContain("could not be read");
  });
});

describe("PostgresDetailPanel", () => {
  const detail: PostgresDetail = {
    statements: { ok: false, reason: "The pg_stat_statements extension is not installed in this database.", howTo: PG_STAT_STATEMENTS_HOW_TO },
    deadTuples: [{ table: "Notification", live: 800, dead: 200, deadPercent: 20, lastAutovacuum: null }],
    waitingLocks: 1,
    blocked: [{ pid: 4242, blockedBy: [17], seconds: 12 }],
    longTransactions: [{ pid: 17, state: "idle in transaction", seconds: 95, application: "prisma" }],
  };

  it("shows how to enable pg_stat_statements instead of failing", () => {
    const markup = text(<PostgresDetailPanel detail={detail} />);
    expect(markup).toContain("Slowest statements need pg_stat_statements");
    expect(markup).toContain("shared_preload_libraries");
    expect(markup).toContain("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  });

  it("names dead rows, waiting locks, the blocker and the long transaction", () => {
    const markup = text(<PostgresDetailPanel detail={detail} />);
    expect(markup).toContain("Notification");
    expect(markup).toContain("20%");
    expect(markup).toContain("pid 4242 waits on 17");
    expect(markup).toContain("pid 17");
    expect(markup).toContain("idle in transaction");
  });

  it("lists the slowest statements when the extension is on", () => {
    const markup = text(
      <PostgresDetailPanel
        detail={{
          ...detail,
          statements: { ok: true, schema: "public", rows: [{ query: "SELECT 1", calls: 9, totalMs: 1500, meanMs: 166.67, rows: 9 }] },
        }}
      />,
    );
    expect(markup).toContain("SELECT 1");
    expect(markup).toContain("166.67 ms");
    expect(markup).toContain("schema public");
  });
});

describe("JobsTable and QueueSummary", () => {
  const job: PlatformJobRow = {
    key: "demo-reminders",
    label: "Demo reminders",
    detail: "Sends the reminders.",
    href: "/admin/demo-bookings",
    pausable: true,
    runnable: true,
    paused: false,
    pausedAt: null,
    lastStartedAt: new Date("2026-12-08T10:00:00Z"),
    lastDurationMs: 1200,
    lastStatus: "failed",
    lastError: "SES throttled",
    lastSummary: null,
    runCount: 40,
    failCount: 1,
    nextRunAt: new Date("2026-12-08T10:05:00Z"),
  };

  it("shows last run, outcome and the controls the registry allows", () => {
    const markup = text(<JobsTable jobs={[job]} recorded tickMinutes={5} />);
    expect(markup).toContain("Demo reminders");
    expect(markup).toContain("40 runs, 1 failed");
    expect(markup).toContain("SES throttled");
    expect(markup).toContain("Pause");
    expect(markup).toContain("Run now");
  });

  it("says paused instead of a next run, offers resume, and marks clock-only jobs", () => {
    const markup = text(
      <JobsTable
        jobs={[
          { ...job, paused: true, nextRunAt: null },
          { ...job, key: "account-deletions", label: "Account erasure", pausable: false, runnable: false },
        ]}
        recorded
        tickMinutes={5}
      />,
    );
    expect(markup).toContain("paused");
    expect(markup).toContain("Resume");
    expect(markup).toContain("Clock only");
  });

  it("explains an unrecorded registry before migration 091", () => {
    expect(text(<JobsTable jobs={[{ ...job, lastStartedAt: null, lastStatus: null }]} recorded={false} tickMinutes={5} />)).toContain(
      "migration 091",
    );
  });

  it("summarises the newest automation run and the generator queue", () => {
    const markup = text(
      <QueueSummary
        queues={{
          automation: { id: "r1", rule: "Nudge idle leads", status: "ok", startedAt: new Date("2026-12-08T10:00:00Z"), finishedAt: new Date("2026-12-08T10:00:02Z") },
          generation: null,
          generationWaiting: 3,
        }}
      />,
    );
    expect(markup).toContain("Nudge idle leads");
    expect(markup).toContain("3 waiting or running");
    expect(markup).toContain("No generation job has been queued");
  });
});

describe("AwsPanel", () => {
  it("shows SES's live quota and the bucket's size, floor and storage cost", () => {
    const markup = text(
      <AwsPanel
        aws={{
          ses: {
            max24HourSend: 50000,
            maxSendRate: 14,
            sentLast24Hours: 1200,
            productionAccess: false,
            sendingEnabled: true,
            enforcementStatus: null,
          },
          sesRegion: "ap-south-1",
          sesProblem: null,
          s3: {
            bucket: "ibgram-uploads",
            region: "ap-south-1",
            objects: 5000,
            bytes: 2048,
            capped: true,
            costCents: 1005,
            usdPerGbMonth: "0.025",
          },
          s3Problem: null,
        }}
      />,
    );
    expect(markup).toContain("1,200 of 50,000");
    expect(markup).toContain("sandbox");
    expect(markup).toContain("At least 5,000 objects");
    expect(markup).toContain("About $10.05 a month at $0.025/GB");
  });

  it("says why each half is missing", () => {
    const markup = text(
      <AwsPanel
        aws={{ ses: null, sesRegion: "ap-south-1", sesProblem: "needs ses:GetAccount", s3: null, s3Problem: "needs s3:ListBucket" }}
      />,
    );
    expect(markup).toContain("needs ses:GetAccount");
    expect(markup).toContain("needs s3:ListBucket");
  });
});
